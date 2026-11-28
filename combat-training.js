(function () {
  "use strict";

  const CM = window.CombatModel;
  const $ = id => {
    const e = document.getElementById(id);
    if (!e) throw new Error("Missing DOM element #" + id);
    return e;
  };
  const dom = {};
  for (const id of ["preset", "run", "cancel", "progress", "runState", "notes", "plot", "strip", "play", "speed", "scrub", "timeOut",
    "showTruth", "evPrev", "evNext", "evRange", "evFollow", "showContacts", "showCones", "showFuture", "fit", "legend", "evFilter", "evBody", "info", "params", "dirtyNote", "reset",
    "saveName", "save", "reports", "saved", "load", "del", "summary", "state", "compare", "limits", "fatal"]) dom[id] = $(id);

  const STORE_KEY = "combatTraining.saved.v1";
  const RAD = 180 / Math.PI;
  const GROUP_ORDER = ["Scenario", "Approach", "Sensors", "Laser", "Fire control", "Shield", "Warhead", "Deception", "Pickets & evasion", "Other"];
  // Fallback metadata for flat DEFAULTS keys when the backend publishes no PARAMETER_SCHEMA.
  const FALLBACK = {
    seed: ["Scenario", "Seed", "seed", "", "Deterministic: the same seed and parameters reproduce the same run."],
    duration: ["Scenario", "Duration", "number", "model s", "Simulated time span."],
    maxSpeed: ["Approach", "Max speed", "number", "model dist/s", "Speed bound used by tracking hypotheses; distances and times are scaled model units, not SI."],
    scoutWidth: ["Sensors", "Scout arc width", "number", "rad", "Wide, low-resolution passive sensing window."],
    scoutDuty: ["Sensors", "Scout duty", "number", "", "Fraction of time the scout window is open."],
    targeterWidth: ["Sensors", "Targeter width", "number", "rad", "Narrow active window cued by sensor tracks; narrower is more precise but needs a good cue."],
    targeterDuty: ["Sensors", "Targeter duty", "number", "", "Fraction of time the active targeter emits; emitting is itself observable."],
    sensorCadence: ["Sensors", "Sensor cadence", "number", "model s", "Interval between measurement epochs."],
    processingLatency: ["Sensors", "Processing latency", "number", "model s", "Delay from reception to usable track."],
    bearingNoise: ["Sensors", "Bearing noise", "number", "rad", "1-sigma Gaussian bearing error."],
    delayNoise: ["Sensors", "Delay noise", "number", "model s", "Jitter of delivery delay."],
    minSNR: ["Sensors", "Min SNR", "number", "", "Detection threshold in a simplified signal model."],
    laserPower: ["Laser", "Power", "number", "model energy/s", "Energy delivered per unit time on target before spreading loss."],
    pulseDuration: ["Laser", "Pulse duration", "number", "model s", "Finite pulse length; the pulse travels at c."],
    laserCadence: ["Laser", "Cadence", "number", "model s", "Minimum interval between shots."],
    beamWaist: ["Laser", "Beam waist", "number", "model dist", "Initial beam radius."],
    beamDivergence: ["Laser", "Divergence", "number", "rad", "Beam radius grows linearly with range."],
    hitThreshold: ["Fire control", "Hit confidence", "number", "", "Minimum estimated hit probability to fire."],
    priority: ["Fire control", "Priority", "select", "", "Target ordering rule."],
    shieldCapacity: ["Shield", "Capacity", "number", "model energy", "Energy absorbed before the shield fails."],
    shieldRecharge: ["Shield", "Recharge", "number", "model energy/s", "Capacity restored per unit time."],
    shieldWidth: ["Shield", "Width", "number", "rad", "Angular width of the directional shield."],
    thrustScale: ["Approach", "Thrust scale", "number", "", "Scales scripted thrust divided by attached mass; the defence cannot see this."],
    shieldCooldown: ["Shield", "Recharge delay", "number", "model s", "Time without absorbed hits before each shield module resumes recharge."],
    shieldBrightness: ["Shield", "Emission brightness", "number", "", "How visible an active shield is to sensors."],
    shieldHeadingMode: ["Shield", "Heading mode", "select", "", "Fixed heading, or turned toward the tracked contact."],
    concealFactor: ["Deception", "Conceal factor", "number", "", "Fraction by which the attacker's signature is reduced."],
    displacement: ["Deception", "Bearing displacement", "number", "rad", "Bias added to the apparent bearing."],
    jamPower: ["Deception", "Jam power", "number", "", "Noise level injected into sensors."],
    deceptionWidth: ["Deception", "Deception width", "number", "rad", "Angular width over which deception acts."],
    blastRadius: ["Warhead", "Blast radius", "number", "model dist", "Radius within which a detonation damages bodies."],
    mu: ["Approach", "Gravity parameter", "number", "", "Central gravitational parameter; orbits are integrated from it."],
    c: ["Approach", "Signal speed", "number", "model dist/s", "Light-speed analogue: sensing and laser pulses travel at this finite speed."],
    shieldHeadingOffset: ["Shield", "Heading offset", "number", "rad", "Rotation of the shield centre away from the tracked contact; large offsets leave the threatened side uncovered."],
    shieldMass: ["Shield", "Mass", "number", "", "Mass cost of the shield on its ship."],
    deceptionMode: ["Deception", "Deception mode", "select", "", "Decoy or emission behaviour used by the attacker."],
  };
  const HIDE_FALLBACK = new Set(["dt", "sampleInterval", "c", "mu", "centralRadius"]);

  const state = {
    presetId: null, preset: null, config: null, schema: [], values: {}, defaults: {},
    mode: "preset", plan: null, result: null, shown: null, summaries: [], token: 0, ctrl: null, running: false,
    idx: 0, playing: false, lastTick: 0, playT: 0,
    view: { cx: 0, cy: 0, scale: 1, fit: null }, selected: null,
  };

  const get = (o, k) => o == null ? undefined : o[k];
  const num = (...v) => { for (const x of v) if (typeof x === "number" && isFinite(x)) return x; return undefined; };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const fmt = (v, d = 3) => {
    if (v == null || v === "") return "—";
    if (typeof v === "boolean") return v ? "yes" : "no";
    if (typeof v !== "number") return esc(v);
    if (!isFinite(v)) return String(v);
    const a = Math.abs(v);
    return a !== 0 && (a >= 1e5 || a < 1e-3) ? v.toExponential(2) : String(+v.toFixed(d));
  };
  const fmtT = t => t == null ? "—" : (+t).toFixed(1);

  function fatal(e) {
    dom.fatal.style.display = "block";
    dom.fatal.textContent = "Combat training failed: " + (e && e.stack || e);
  }

  // ---------- frame accessors tolerant of canonical and alias field names ----------
  const fT = f => num(f.time, f.t, 0);
  const bPos = b => b.pos ? [b.pos[0], b.pos[1]] : [b.x, b.y];
  const bFriendly = b => b.team ? b.team === "friendly" : b.side === "defender";
  const bRadius = b => num(b.radius, b.radiusM, 4);
  const evT = e => num(e.time, e.t, 0);
  const evActor = e => e.actorId != null ? e.actorId : e.actor;

  // ---------- schema ----------
  function buildSchema(config) {
    const out = [];
    const given = Array.isArray(CM.PARAMETER_SCHEMA) ? CM.PARAMETER_SCHEMA : null;
    if (given) {
      for (const p of given) {
        if (!p || !p.key) continue;
        if (Array.isArray(p.presets) && !p.presets.includes(state.presetId)) continue;
        const m = FALLBACK[p.key];
        const q = Object.assign({ type: "number", group: "Other", label: p.key }, p);
        if (m && !q.tooltip) q.tooltip = m[4];
        if (m && (!q.unit || q.unit === "scaled") && m[3]) q.unit = m[3];
        out.push(q);
      }
    } else {
      for (const k of Object.keys(CM.DEFAULTS || {})) {
        if (HIDE_FALLBACK.has(k)) continue;
        const v = (CM.DEFAULTS)[k];
        const m = FALLBACK[k];
        const type = m ? m[2] : typeof v === "boolean" ? "bool" : typeof v === "number" ? "number" : null;
        if (!type) continue;
        out.push({ key: k, group: m ? m[0] : "Other", label: m ? m[1] : k, type, unit: m ? m[3] : "", tooltip: m ? m[4] : "" });
      }
    }
    // Only offer controls whose key the created scenario actually carries (or the schema declares a default).
    return out.filter(p => config[p.key] !== undefined || p.default !== undefined || p.type === "seed");
  }
  const ANGLE_KEYS = new Set(["scoutWidth", "targeterWidth", "shieldWidth", "deceptionWidth", "bearingNoise", "beamDivergence", "shieldHeadingOffset", "displacement"]);
  const isAngle = p => p.unit === "rad" || ANGLE_KEYS.has(p.key);
  const toDisp = (p, v) => typeof v === "number" && isAngle(p) ? v * RAD : v;
  const fromDisp = (p, v) => isAngle(p) ? v / RAD : v;

  function loadPreset(id) {
    state.presetId = id;
    state.preset = (CM.PRESETS || []).find(p => p.id === id) || { id, name: id };
    state.config = CM.createScenario(id, {});
    state.schema = buildSchema(state.config);
    state.defaults = {};
    for (const p of state.schema) state.defaults[p.key] = state.config[p.key] !== undefined ? state.config[p.key] : p.default;
    state.values = Object.assign({}, state.defaults);
    renderInfo();
    renderParams();
    updateDirty();
  }

  const diffKeys = (a, b) => Object.keys(a).filter(k => a[k] !== b[k]);
  const overrides = () => {
    const o = {};
    for (const k of diffKeys(state.values, state.defaults)) o[k] = state.values[k];
    return o;
  };

  const CASE_NOTES = [
    ["Rear-facing picket", /rear/, "A picket ahead of the fleet and looking back often detects the missile only after it has passed; it is an ambush sensor, not early warning. Compare first-detect time with the outward-warning layout."],
    ["Relays are not instant sensors", /relay|quantum/, "Ordinary EM relay delivers no earlier than direct light (|target-picket| + |picket-fleet| ≥ |target-fleet|); its value is geometry and signal strength. Quantum delivery has far less report age but does not create the observation. Check report latency, not just detection time."],
    ["Same budget, different distribution", /picket|baseline|jink/, "Layouts use the same module budget (see the module and power ledger), distributed differently; changing the layout moves capability, it does not add any."],
    ["Orbital tracker recipes", /picket-baseline/, "Same seed 1573, change only Tracker mode (cv vs gravity). Backend-reported runs: μ3000/c20: track RMS 1.205 vs 0.834, both penetrate. μ5000/c20: 2.055 vs 0.919, both penetrate. μ5000/c40: 0.697 vs 0.522, both neutralize. Error improves with gravity-aware tracking; outcomes need not differ."],
    ["Evasion", /jink/, "Jinking is bounded onboard thrust on a fixed schedule. A competent orbital-aware tracker should predict gravity curvature; only unmodeled maneuver error counts as miss. Check jink timing against first-fire time."],
  ];
  function caseNotes(id) {
    const hits = CASE_NOTES.filter(n => n[1].test(String(id)));
    if (!hits.length) return "";
    return `<p><b>Case notes</b></p><ul>${hits.map(n => `<li><b>${esc(n[0])}:</b> ${esc(n[2])}</li>`).join("")}</ul>` +
      `<p class="muted">Hypotheses under test in scaled, uncalibrated units. Confidence scores are not calibrated probabilities.</p>`;
  }
  function renderInfo() {
    const p = state.preset;
    const list = (title, a) => Array.isArray(a) && a.length ? `<p><b>${title}</b></p><ul>${a.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : "";
    dom.info.innerHTML = `<p><b>${esc(p.name || p.id)}</b></p><p>${esc(p.description || p.summary || "")}</p>` +
      list("Objectives", p.objectives) + list("What to observe", p.observe) + caseNotes(p.id);
  }

  function renderParams() {
    dom.params.innerHTML = "";
    const groups = new Map();
    for (const p of state.schema) {
      if (!groups.has(p.group)) groups.set(p.group, []);
      groups.get(p.group).push(p);
    }
    const names = [...groups.keys()].sort((a, b) => (GROUP_ORDER.indexOf(a) + 1 || 99) - (GROUP_ORDER.indexOf(b) + 1 || 99));
    for (const g of names) {
      const d = document.createElement("details");
      d.id = "grp-" + g.replace(/\W+/g, "-");
      const s = document.createElement("summary");
      s.textContent = g;
      d.appendChild(s);
      for (const p of groups.get(g)) d.appendChild(paramRow(p));
      dom.params.appendChild(d);
    }
  }

  function paramRow(p) {
    const row = document.createElement("div");
    row.className = "prm";
    row.id = "prm-" + p.key;
    const label = document.createElement("label");
    label.title = p.tooltip || "";
    label.htmlFor = "in-" + p.key;
    label.textContent = p.label;
    row.appendChild(label);
    const right = document.createElement("span");
    let input;
    if (p.type === "select") {
      input = document.createElement("select");
      let opts = p.options;
      if (!opts) opts = Array.isArray(CM.OPTIONS && CM.OPTIONS[p.key]) ? CM.OPTIONS[p.key] : [state.values[p.key]];
      input.innerHTML = opts.map(o => {
        const v = typeof o === "object" ? o.value : o;
        const l = typeof o === "object" ? (o.label || o.value) : o;
        return `<option value="${esc(v)}">${esc(l)}</option>`;
      }).join("");
      input.value = state.values[p.key];
    } else if (p.type === "bool") {
      input = document.createElement("input");
      input.type = "checkbox";
      input.checked = !!state.values[p.key];
    } else {
      input = document.createElement("input");
      input.type = "number";
      input.step = p.type === "seed" ? "1" : "any";
      if (p.min !== undefined) input.min = String(toDisp(p, p.min));
      if (p.max !== undefined) input.max = String(toDisp(p, p.max));
      input.value = String(+toDisp(p, state.values[p.key]).toPrecision(5));
    }
    input.id = "in-" + p.key;
    input.title = p.tooltip || "";
    input.addEventListener(p.type === "select" || p.type === "bool" ? "change" : "input", () => {
      let v;
      if (p.type === "bool") v = !!input.checked;
      else if (p.type === "select") {
        const o = (p.options || []).find(x => String(typeof x === "object" ? x.value : x) === input.value);
        v = o !== undefined ? (typeof o === "object" ? o.value : o) : input.value;
      } else {
        const raw = parseFloat(input.value);
        if (!isFinite(raw)) return;
        v = fromDisp(p, raw);
        if (p.type === "seed") v = Math.trunc(v);
        if (p.min !== undefined) v = Math.max(p.min, v);
        if (p.max !== undefined) v = Math.min(p.max, v);
      }
      state.values[p.key] = v;
      row.className = "prm" + (v !== state.defaults[p.key] ? " changed" : "");
      updateDirty();
    });
    right.appendChild(input);
    const u = document.createElement("span");
    u.className = "u";
    u.textContent = " " + (isAngle(p) ? "°" : p.unit || "");
    right.appendChild(u);
    row.appendChild(right);
    return row;
  }

  function updateDirty() {
    const shownVals = state.shown && state.shown.values;
    const curId = state.mode !== "preset" ? "plan" : state.presetId, curVals = state.mode !== "preset" ? stagedPlan() : state.values;
    const stale = !shownVals || state.shown.presetId !== curId || diffKeys(curVals, shownVals).length > 0;
    dom.run.className = "primary" + (stale ? " dirty" : "");
    const n = shownVals && state.shown.presetId === curId ? diffKeys(curVals, shownVals).length : null;
    dom.dirtyNote.textContent = state.shown ? (stale ? (n == null ? "(different scenario staged)" : `(${n} staged, not run)`) : "(matches displayed run)") : "";
  }

  // ---------- running ----------
  function run() {
    if (state.mode !== "preset") return runPlanMatch();
    if (state.ctrl) state.ctrl.abort();
    const token = ++state.token;
    const ctrl = typeof AbortController === "function" ? new AbortController() : { signal: undefined, abort() {} };
    state.ctrl = ctrl;
    state.running = true;
    state.playing = false;
    setBusy(true, "Building…");
    const values = Object.assign({}, state.values);
    const presetId = state.presetId;
    let config;
    try { config = CM.createScenario(presetId, overrides()); } catch (e) { setBusy(false, ""); return fatal(e); }
    CM.runScenarioAsync(config, {
      signal: ctrl.signal, yieldMs: 8,
      onProgress: f => { if (token === state.token) dom.progress.value = f; },
    }).then(res => {
      if (token !== state.token) return;
      publish(res, values, presetId);
    }).catch(e => {
      if (token !== state.token) return;
      if (e && e.name === "AbortError") return setBusy(false, "Cancelled.");
      setBusy(false, "Run failed.");
      fatal(e);
    });
  }

  function cancel() {
    if (!state.running) return;
    state.token++;
    if (state.ctrl) state.ctrl.abort();
    state.running = false;
    setBusy(false, "Cancelled; displayed run unchanged.");
  }

  function setBusy(b, msg) {
    state.running = b;
    dom.cancel.disabled = !b;
    dom.progress.hidden = !b;
    dom.progress.value = 0;
    dom.runState.textContent = msg;
    document.body.setAttribute("aria-busy", String(b));
  }

  function publish(res, values, presetId, name, extra) {
    const frames = res.frames || [];
    state.result = res;
    state.shown = { values, presetId, name: name || (state.preset && state.preset.name) || presetId };
    state.summaries.unshift({ presetId, name: state.shown.name, values, summary: Object.assign({}, res.summary) });
    state.summaries.length = Math.min(state.summaries.length, 2);
    state.idx = 0;
    state.selected = null;
    prepareTrails(frames);
    prepareShots(res);
    state.view.fit = computeFit(frames);
    fitView();
    dom.scrub.max = String(Math.max(0, frames.length - 1));
    dom.scrub.value = "0";
    dom.scrub.disabled = dom.play.disabled = frames.length === 0;
    setBusy(false, `Done: ${frames.length} frames, ${(res.events || []).length} events.`);
    renderSummary(res);
    if (presetId === "plan") renderPlanResult(res, values, extra || {}); else clearPlanResult();
    renderLimits(res);
    renderReports();
    renderCompare();
    renderEventFilter();
    renderEvents();
    updateDirty();
    seek(0);
    if (presetId === "plan" && frames.length) togglePlay();
  }

  // ---------- geometry/view ----------
  let trails = new Map();
  function prepareTrails(frames) {
    trails = new Map();
    frames.forEach((f, i) => {
      for (const b of f.bodies || []) {
        let t = trails.get(b.id);
        if (!t) trails.set(b.id, t = { friendly: bFriendly(b), kind: b.kind, pts: [] });
        const p = bPos(b);
        if (isFinite(p[0]) && isFinite(p[1])) t.pts.push([p[0], p[1], i, b.alive !== false]);
      }
    });
  }
  function computeFit(frames) {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const t of trails.values()) for (const p of t.pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]); }
    if (!isFinite(x0)) { x0 = -100; x1 = 100; y0 = -100; y1 = 100; }
    const pad = Math.max(10, 0.08 * Math.max(x1 - x0, y1 - y0));
    return { x0: x0 - pad, x1: x1 + pad, y0: y0 - pad, y1: y1 + pad };
  }
  function fitView() {
    const f = state.view.fit || { x0: -100, x1: 100, y0: -100, y1: 100 };
    const c = dom.plot;
    state.view.cx = (f.x0 + f.x1) / 2;
    state.view.cy = (f.y0 + f.y1) / 2;
    state.view.scale = Math.min(c.width / (f.x1 - f.x0), c.height / (f.y1 - f.y0));
  }
  const sx = x => dom.plot.width / 2 + (x - state.view.cx) * state.view.scale;
  const sy = y => dom.plot.height / 2 - (y - state.view.cy) * state.view.scale;

  // ---------- drawing ----------
  const SHOT_LINGER = 0.45;
  let shotList = [];
  function prepareShots(res) {
    const frames = res.frames || [];
    shotList = [];
    for (const e of res.events || []) {
      if (e.type !== "fire" || typeof e.predictedX !== "number" || typeof e.predictedY !== "number") continue;
      const t = evT(e), actor = evActor(e);
      let lo = 0, hi = frames.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (fT(frames[m]) < t) lo = m + 1; else hi = m; }
      const b = frames[lo] && (frames[lo].bodies || []).find(x => x.id === actor);
      if (!b || !bFriendly(b)) continue;
      const o = bPos(b), cc = num((res.scenario || {}).c, 80), d = Math.hypot(e.predictedX - o[0], e.predictedY - o[1]);
      shotList.push({ t, actor, x: e.predictedX, y: e.predictedY, origin: o, end: num(e.hitEpoch) !== undefined && e.hitEpoch >= t ? Math.min(e.hitEpoch, t + d / cc + 0.5) : t + d / cc });
    }
  }
  const COL = { friendly: "#7fb7ff", enemy: "#ff9a7a", missile: "#ffd36b", decoy: "#d4a2ff" };
  const colorOf = b => b.kind === "missile" ? COL.missile : b.kind === "decoy" ? COL.decoy : bFriendly(b) ? COL.friendly : COL.enemy;

  function beamEnds(b) {
    const cfg = state.result && state.result.scenario || state.config || {};
    const len = num(cfg.pulseDuration, 0.1) * num(cfg.c, 80);
    if (b.headPos && b.from && b.dir) {
      const hx = b.headPos[0], hy = b.headPos[1];
      const run = Math.min(len, Math.hypot(hx - b.from[0], hy - b.from[1]));
      return [[hx - b.dir[0] * run, hy - b.dir[1] * run], [hx, hy]];
    }
    if (b.tailPos && b.headPos) return [b.tailPos, b.headPos];
    if (b.tail && b.head) return [[b.tail.x, b.tail.y], [b.head.x, b.head.y]];
    if ([b.x0, b.y0, b.x1, b.y1].every(v => typeof v === "number")) return [[b.x0, b.y0], [b.x1, b.y1]];
    if ([b.tailX, b.tailY, b.headX, b.headY].every(v => typeof v === "number")) return [[b.tailX, b.tailY], [b.headX, b.headY]];
    if (typeof b.x === "number" && typeof b.y === "number" && typeof b.heading === "number") {
      const len = num(b.length, b.lengthM, 20);
      return [[b.x, b.y], [b.x + len * Math.cos(b.heading), b.y + len * Math.sin(b.heading)]];
    }
    return null;
  }

  // 1-sigma position ellipse from a controller-side track covariance (2x2, 4x4 state-major or {xx,xy,yy}); null when absent.
  function covEllipse(k) {
    const c = k.covariance || k.cov;
    let xx, xy, yy;
    if (Array.isArray(c) && Array.isArray(c[0]) && c.length >= 2) { xx = c[0][0]; xy = c[0][1]; yy = c[1][1]; }
    else if (Array.isArray(c) && c.length === 4) { xx = c[0]; xy = c[1]; yy = c[3]; }
    else if (c && typeof c === "object") { xx = c.xx; xy = c.xy; yy = c.yy; }
    if (![xx, xy, yy].every(v => typeof v === "number" && isFinite(v)) || xx < 0 || yy < 0) return null;
    const m = (xx + yy) / 2, d = Math.sqrt(Math.max(0, ((xx - yy) / 2) ** 2 + xy * xy));
    return { a: Math.sqrt(Math.max(0, m + d)), b: Math.sqrt(Math.max(0, m - d)), angle: 0.5 * Math.atan2(2 * xy, xx - yy) };
  }
  const relayList = f => f.relays || f.links || f.relayEvents || [];
  const linkEnd = (byId, e, keys, ptKeys) => {
    for (const k of keys) if (e[k] != null && byId.has(e[k])) return bPos(byId.get(e[k]));
    for (const k of ptKeys) if (Array.isArray(e[k]) && e[k].length >= 2) return e[k];
    return null;
  };

  function draw() {
    const c = dom.plot, g = c.getContext("2d");
    g.clearRect(0, 0, c.width, c.height);
    const res = state.result;
    if (!res || !(res.frames || []).length) {
      g.fillStyle = "#8fa7ae"; g.font = "16px system-ui"; g.fillText(state.running ? "Building…" : state.mode !== "preset" ? "Press Run & watch." : "Press Run.", 20, 30);
      return;
    }
    const f = res.frames[state.idx];
    const truth = dom.showTruth.checked;
    const px = Math.max(1, c.width / 1000);
    g.lineWidth = px;
    const sc = state.view.scale;
    const bodies = f.bodies || [];

    // gravitating centre, when the model exposes the radius
    const cr = num(res.scenario && res.scenario.centralRadius, state.config && state.config.centralRadius);
    g.strokeStyle = "#27404a";
    g.beginPath(); g.arc(sx(0), sy(0), Math.max(2, (cr || 4) * sc), 0, 7); g.stroke();

    // trails from integrated history (own always; enemy only when truth is on)
    for (const [id, t] of trails) {
      if (!t.friendly && !truth) continue;
      const col = t.kind === "missile" ? COL.missile : t.kind === "decoy" ? COL.decoy : t.friendly ? COL.friendly : COL.enemy;
      const stroke = (from, to, alpha) => {
        g.globalAlpha = alpha; g.strokeStyle = col; g.beginPath();
        let started = false;
        for (let i = from; i <= to; i++) {
          const p = t.pts[i];
          if (!p) continue;
          if (!started) { g.moveTo(sx(p[0]), sy(p[1])); started = true; } else g.lineTo(sx(p[0]), sy(p[1]));
        }
        g.stroke();
      };
      let last = -1;
      for (let i = 0; i < t.pts.length; i++) if (t.pts[i][2] <= state.idx) last = i; else break;
      if (dom.showFuture.checked) stroke(Math.max(0, last), t.pts.length - 1, 0.25);
      if (last >= 0) stroke(Math.max(0, last - 400), last, 0.8);
      g.globalAlpha = 1;
    }

    // sensor windows (scout wide, targeter narrow)
    if (dom.showCones.checked) {
      const byId = new Map(bodies.map(b => [b.id, b]));
      for (const w of f.windows || f.sensorCones || []) {
        const ob = byId.get(w.observerId != null ? w.observerId : w.ownerId);
        if (!ob || w.active === false) continue;
        const targeter = w.kind === "targeter" || w.mode === "targeter";
        const h = num(w.heading, w.dir), wd = num(w.width, 2 * (w.halfAngleRad || 0.1));
        if (h === undefined) continue;
        const [x, y] = bPos(ob), rr = (targeter ? 160 : 90) * sc;
        g.fillStyle = targeter ? "rgba(255,211,107,.16)" : "rgba(127,224,207,.08)";
        g.beginPath(); g.moveTo(sx(x), sy(y)); g.arc(sx(x), sy(y), rr, -(h + wd / 2), -(h - wd / 2)); g.closePath(); g.fill();
        g.strokeStyle = targeter ? "rgba(255,211,107,.7)" : "rgba(127,224,207,.5)";
        g.setLineDash && g.setLineDash(targeter ? [] : [5, 4]);
        g.stroke();
        g.setLineDash && g.setLineDash([]);
      }
      const cfg = state.result && state.result.scenario || state.config || {};
      for (const b of bodies) {
        const mode = b.deceptionMode || cfg.deceptionMode;
        if ((!truth && !bFriendly(b)) || b.alive === false || !["conceal", "displace", "jam"].includes(mode) ||
          !(b.modules || []).some(m => m.type === "deceiver" && !m.payloadId && m.hp > 0)) continue;
        const [x, y] = bPos(b), h = num(b.deceptionHeading, cfg.deceptionHeading), w = cfg.deceptionWidth;
        if (!Number.isFinite(h) || !Number.isFinite(w)) continue;
        g.strokeStyle = "#d4a2ff"; g.fillStyle = "rgba(212,162,255,.05)";
        g.setLineDash && g.setLineDash([2, 5]);
        g.beginPath(); g.moveTo(sx(x), sy(y)); g.arc(sx(x), sy(y), 110 * sc, -(h + w / 2), -(h - w / 2)); g.closePath(); g.fill(); g.stroke();
        const target = byId.get(b.deceptionTargetId);
        if (target && target.id !== b.id) {
          const [tx, ty] = bPos(target);
          g.beginPath(); g.moveTo(sx(x), sy(y)); g.lineTo(sx(tx), sy(ty)); g.stroke();
        }
        g.setLineDash && g.setLineDash([]);
      }
    }

    // bodies
    for (const b of bodies) {
      const fr = bFriendly(b);
      if (!fr && !truth) continue;
      const [x, y] = bPos(b);
      const r = Math.max(3 * px, bRadius(b) * sc);
      g.globalAlpha = truth && !fr ? 0.85 : 1;
      g.strokeStyle = g.fillStyle = colorOf(b);
      const warhead = (b.modules || []).find(m => m.type === "warhead");
      const disabled = b.alive !== false && b.kind === "missile" && warhead && (warhead.alive === false || warhead.hp <= 0);
      const drives = (b.modules || []).filter(m => m.type === "drive" && !m.payloadId);
      const drifting = b.alive !== false && drives.length > 0 && drives.every(m => m.hp <= 0);
      if (disabled) {
        g.setLineDash && g.setLineDash([3, 2]);
        g.beginPath(); g.moveTo(sx(x), sy(y) - r); g.lineTo(sx(x) + r, sy(y) + r); g.lineTo(sx(x) - r, sy(y) + r); g.closePath(); g.stroke();
        g.setLineDash && g.setLineDash([]);
      } else if (b.alive === false) {
        g.beginPath(); g.moveTo(sx(x) - r, sy(y) - r); g.lineTo(sx(x) + r, sy(y) + r); g.moveTo(sx(x) + r, sy(y) - r); g.lineTo(sx(x) - r, sy(y) + r); g.stroke();
      } else {
        g.beginPath();
        if (b.kind === "missile") { g.moveTo(sx(x), sy(y) - r); g.lineTo(sx(x) + r, sy(y) + r); g.lineTo(sx(x) - r, sy(y) + r); g.closePath(); g.fill(); } else if (b.kind === "decoy") { g.rect(sx(x) - r * .7, sy(y) - r * .7, r * 1.4, r * 1.4); g.stroke(); } else { g.arc(sx(x), sy(y), r, 0, 7); g.fill(); }
      }
      g.globalAlpha = 1;
      const sh = b.shield;
      if (sh && b.alive !== false) {
        const cap = num(sh.cap, sh.capacity), mx = num(sh.max, sh.maxCapacity, 1), h = num(sh.centerRad, sh.heading), w = num(sh.halfWidthRad, sh.width / 2);
        if (h !== undefined && w !== undefined) {
          g.strokeStyle = cap > 0 ? "#80dcce" : "#ff8d8d";
          g.globalAlpha = cap > 0 ? 0.35 + 0.65 * Math.min(1, cap / mx) : 0.5;
          g.lineWidth = 3 * px;
          g.beginPath(); g.arc(sx(x), sy(y), r + 6 * px, -(h + w), -(h - w)); g.stroke();
          g.lineWidth = px; g.globalAlpha = 1;
        }
      }
      if (b.id === state.selected) { g.strokeStyle = "#fff"; g.beginPath(); g.arc(sx(x), sy(y), r + 10 * px, 0, 7); g.stroke(); }
      if (fr || truth) { g.fillStyle = "#8fa7ae"; g.font = 11 * px + "px system-ui"; g.fillText(String(b.id) + (disabled ? " (warhead disabled)" : drifting ? " (drive disabled; drifting)" : ""), sx(x) + r + 3, sy(y) - r - 2); }
    }

    // estimated contacts with 1-sigma circles; bearing-only contacts have no position
    if (dom.showContacts.checked) {
      for (const k of f.contacts || []) {
        const x = num(k.x, k.pos && k.pos[0]), y = num(k.y, k.pos && k.pos[1]);
        if (x === undefined || y === undefined) continue;
        const sg = num(k.positionSigma, k.sigmaM, 0) * sc;
        g.strokeStyle = "#ffffff"; g.globalAlpha = 0.5 + 0.5 * Math.min(1, num(k.confidence, 0.5));
        g.setLineDash && g.setLineDash([4, 3]);
        const el = covEllipse(k);
        g.beginPath();
        if (el && typeof g.ellipse === "function") g.ellipse(sx(x), sy(y), Math.max(el.a * sc, 2), Math.max(el.b * sc, 2), -el.angle, 0, 7);
        else g.arc(sx(x), sy(y), Math.max(sg, 2), 0, 7);
        g.stroke();
        g.setLineDash && g.setLineDash([]);
        g.beginPath(); g.moveTo(sx(x) - 4, sy(y)); g.lineTo(sx(x) + 4, sy(y)); g.moveTo(sx(x), sy(y) - 4); g.lineTo(sx(x), sy(y) + 4); g.stroke();
        g.globalAlpha = 1;
      }
    }

    // relay/report links between controllers (own assets only; positions are the sender/receiver bodies)
    {
      const byId = new Map(bodies.map(b => [b.id, b]));
      g.strokeStyle = "#d4a2ff"; g.setLineDash && g.setLineDash([2, 4]);
      for (const e of relayList(f)) {
        const a = linkEnd(byId, e, ["sourceId", "fromId", "from", "senderId"], ["fromPos", "from"]);
        const z = linkEnd(byId, e, ["receiverId", "toId", "to"], ["toPos", "to"]);
        const src = e.sourceId != null ? byId.get(e.sourceId) : null;
        if (!a || !z || (!truth && src && !bFriendly(src))) continue;
        g.beginPath(); g.moveTo(sx(a[0]), sy(a[1])); g.lineTo(sx(z[0]), sy(z[1])); g.stroke();
      }
      g.setLineDash && g.setLineDash([]);
    }

    // finite laser pulses
    for (const b of f.beams || f.pulses || []) {
      if (!truth && b.status === "hidden") continue;
      const e = beamEnds(b);
      if (!e) continue;
      g.strokeStyle = "#ff5f5f"; g.lineWidth = 3 * px;
      const hx = sx(e[1][0]), hy = sy(e[1][1]);
      let tx = sx(e[0][0]), ty = sy(e[0][1]);
      const L = Math.hypot(hx - tx, hy - ty);
      if (L > 0 && L < 8 * px) { tx = hx + (tx - hx) * 8 * px / L; ty = hy + (ty - hy) * 8 * px / L; }
      g.beginPath(); g.moveTo(tx, ty); g.lineTo(hx, hy); g.stroke();
      g.lineWidth = px;
    }
    // Cosmetic short-lived shot segments from recorded fire decisions, so flights shorter than the frame interval are still seen.
    // Aim points are the controller's own estimates, so this is allowed without developer truth. Not physics output.
    {
      const T = fT(f), cfg = res.scenario || {}, cc = num(cfg.c, 80), len = num(cfg.pulseDuration, 0.08) * cc;
      const have = new Set((f.beams || f.pulses || []).map(b => b.actorId + "@" + (b.firedAt != null ? (+b.firedAt).toFixed(2) : "")));
      const byId = new Map(bodies.map(b => [b.id, b]));
      for (const sh of shotList) {
        if (T < sh.t || T > sh.end + SHOT_LINGER) continue;
        if (have.has(sh.actor + "@" + sh.t.toFixed(2))) continue;
        const src = sh.origin || (byId.get(sh.actor) && bPos(byId.get(sh.actor)));
        if (!src) continue;
        const dist = Math.hypot(sh.x - src[0], sh.y - src[1]) || 1, ux = (sh.x - src[0]) / dist, uy = (sh.y - src[1]) / dist;
        const head = Math.min(dist, cc * (T - sh.t)), tail = Math.max(0, head - len);
        const fade = T > sh.end ? Math.max(0.15, 1 - (T - sh.end) / SHOT_LINGER) : 1;
        g.globalAlpha = 0.85 * fade; g.strokeStyle = "#ff9f7e"; g.lineWidth = 2 * px;
        g.beginPath(); g.moveTo(sx(src[0] + ux * tail), sy(src[1] + uy * tail)); g.lineTo(sx(src[0] + ux * head), sy(src[1] + uy * head)); g.stroke();
        g.globalAlpha = 1; g.lineWidth = px;
      }
    }
    // warhead blasts
    for (const b of f.blasts || []) {
      const [x, y] = b.pos || [b.x, b.y];
      const age = num(b.age, 0), mx = num(b.maxAge, 1);
      g.strokeStyle = "#ffa04a"; g.globalAlpha = Math.max(0.1, 1 - age / mx);
      g.beginPath(); g.arc(sx(x), sy(y), Math.max(3, num(b.radiusM, b.radius, 10) * sc), 0, 7); g.stroke();
      g.globalAlpha = 1;
    }
    drawStrip(f);
  }

  const EVT_COL = { detect: "#7fe0cf", track: "#7fb7ff", cue: "#d4a2ff", fire: "#ff5f5f", hit: "#ffa04a", kill: "#ff8d8d", penetration: "#ff8d8d", detonation: "#ffa04a" };
  const evColor = e => EVT_COL[e.type] || "#8fa7ae";
  function drawStrip(f) {
    const c = dom.strip, g = c.getContext("2d");
    g.clearRect(0, 0, c.width, c.height);
    const frames = state.result.frames, t0 = fT(frames[0]), t1 = fT(frames[frames.length - 1]) || 1;
    const span = Math.max(1e-9, t1 - t0);
    for (const e of state.result.events || []) {
      if (DEBUG_EVENTS.has(e.type)) continue;
      const x = (evT(e) - t0) / span * c.width;
      g.strokeStyle = evColor(e); g.beginPath(); g.moveTo(x, 4); g.lineTo(x, c.height - 4); g.stroke();
    }
    const x = (fT(f) - t0) / span * c.width;
    g.strokeStyle = "#fff"; g.lineWidth = 2; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, c.height); g.stroke(); g.lineWidth = 1;
  }

  // ---------- playback ----------
  function seek(i) {
    const fr = state.result && state.result.frames;
    if (!fr || !fr.length) return draw();
    state.idx = Math.max(0, Math.min(fr.length - 1, i));
    dom.scrub.value = String(state.idx);
    state.playT = fT(fr[state.idx]);
    dom.timeOut.textContent = "t = " + fmtT(state.playT);
    draw();
    renderState();
    markEvents();
  }
  function seekTime(t) {
    const fr = state.result.frames;
    let lo = 0, hi = fr.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (fT(fr[m]) < t) lo = m + 1; else hi = m; }
    seek(lo);
  }
  function tick(now) {
    if (!state.playing) return;
    const fr = state.result.frames;
    const dt = Math.min(0.1, (now - state.lastTick) / 1000);
    state.lastTick = now;
    state.playT += dt * (parseFloat(dom.speed.value) || 1);
    const end = fT(fr[fr.length - 1]);
    if (state.playT >= end) { state.playing = false; dom.play.textContent = "Play"; seek(fr.length - 1); return; }
    const keep = state.playT;
    seekTime(keep);
    state.playT = keep;
    requestAnimationFrame(tick);
  }
  function togglePlay() {
    if (!state.result) return;
    state.playing = !state.playing;
    dom.play.textContent = state.playing ? "Pause" : "Play";
    if (state.playing) {
      if (state.idx >= state.result.frames.length - 1) seek(0);
      state.lastTick = performance.now();
      requestAnimationFrame(tick);
    }
  }

  // ---------- panels ----------
  const FIRST_KEYS = ["firstDetectT", "firstTrackT", "firstFireT"];
  const LABELS = {
    outcome: "Outcome", survived: "Any friendly ship survived", firstDetectT: "Any defender: first detection (t)", firstTrackT: "Any defender: first usable track (t)", firstFireT: "Any defender: first fire (t)",
    reportLatency: "Report latency (sent→delivered)", detections: "Detections", tracksCreated: "Tracks created", rejectedRanges: "Rejected range returns",
    shots: "Laser shots", hits: "Pulse hits", misses: "Pulse misses", energyJ: "Laser energy spent", deflectedEnergy: "Energy absorbed by shields", damageEnergy: "Energy absorbed by hulls",
    neutralizedMissiles: "Warheads neutralized (interception)", penetrations: "Defense penetrations (warhead reached target)", detonations: "Detonations", shipsLost: "Friendly ships lost",
    kills: "Bodies destroyed", shieldRemaining: "Shield energy remaining", pulsesInFlight: "Pulses still in flight",
    budgetLedger: "Module / power budget ledger", mission: "Attacker mission result", noDefenseImpact: "Undefended-control impact", courseMiss: "Approach miss (missed on its own course)",
    centralCrashes: "Central-body collisions", trackRMS: "Tracker position RMS error (developer truth)", shotPredictionRMS: "Shot-prediction RMS error (developer truth)",
    centralWarheadCrashes: "Warheads lost to central-body collision", laserNeutralizations: "Warheads neutralized by laser (interception)", actualMissionImpact: "Warhead actually reached its target (undefended or defended)",
    budgetTotals: "Total budget", totalAssignedPower: "total assigned power (laser + sensor)", assignedSensorPower: "assigned sensor power", nodeEpochs: "Per-node first evidence (t); not early warning unless earlier than fleet", firstReportT: "first report delivered to a controller from another node (t)", trackRMSSamples: "Track error samples", shotPredictionSamples: "Shot-prediction error samples", maneuverDeltaV: "Jink total Δv",
    reportsSent: "Reports sent", reportsDelivered: "Reports delivered", lateReports: "Late (stale) reports", hulls: "hulls", sensors: "sensors", lasers: "lasers", drives: "drives",
    hullMass: "hull mass", moduleMass: "module mass", totalMass: "total mass", assignedLaserPower: "assigned laser power", count: "count", mean: "mean", max: "max",
    fleetLosses: "Protected-fleet ships lost", picketLosses: "Picket ships lost", maneuverBurnTime: "Jink burn time", peakManeuverForce: "Peak jink force", peakManeuverAcceleration: "Peak jink acceleration",
    maneuverFuel: "Jink fuel (not modeled; impulse and Δv are cost proxies)",
    maneuverImpulse: "Jink impulse", deltaV: "Jink Δv", burnSchedule: "Jink burn schedule (start, duration)",
  };
  const GROUPS = [
    ["Timing: first usable evidence and report age", /firstDetect|firstTrack|firstFire|latency|detections|tracksCreated|reports|lateReports|nodeEpochs/i],
    ["Outcome: interception, approach miss, central collision", /outcome|survived|penetrat|neutral|detonat|mission|noDefense|courseMiss|central|miss$|actualMission/i],
    ["Casualties", /lost|losses|kill|casualt|destroyed/i],
    ["Module and power ledger", /budget|ledger|shots|hits|energy|shield|pulses|module|power/i],
    ["Tracker and prediction error (developer truth, not controller-visible)", /rms|trackError|prediction|rejected|covariance|nees|samples/i],
    ["Evasion", /maneuver|deltaV|burn|jink|impulse/i],
  ];
  function flatten(v, path, out) {
    if (Array.isArray(v) && v.length && v.every(x => x && typeof x === "object" && x.nodeId)) {
      for (const n of v) flatten(Object.fromEntries(Object.entries(n).filter(([k]) => k !== "nodeId")), path + "." + n.nodeId, out);
    } else if (v !== null && typeof v === "object") {
      if (Array.isArray(v) && v.every(x => x === null || typeof x !== "object")) out.push([path, v.map(x => fmt(x)).join(", ") || "none"]);
      else if (Array.isArray(v)) out.push([path, v.length ? v.map(x => x && typeof x === "object" ? Object.entries(x).map(([k, y]) => k + " " + fmt(y)).join(" ") : fmt(x)).join(" | ") : "none"]);
      else for (const k of Object.keys(v)) flatten(v[k], path ? path + "." + k : k, out);
    } else out.push([path, v]);
    return out;
  }
  const labelOf = path => {
    const top = path.split(".")[0], rest = path.split(".").slice(1);
    if (LABELS[path]) return { text: LABELS[path], known: true };
    if (LABELS[top]) return { text: LABELS[top] + (rest.length ? " — " + rest.map(r => LABELS[r] || r).join(": ") : ""), known: true };
    return { text: path, known: false };
  };
  const rowValue = (path, v) => v === null && FIRST_KEYS.includes(path) ? "never in this run" : v === null && /latency/i.test(path) ? "no report delivered" : fmt(v);
  function derivedCasualties(res) {
    const fr = res.frames || [], last = fr[fr.length - 1];
    if (!last) return [];
    const ships = (last.bodies || []).filter(b => bFriendly(b) && b.kind === "ship");
    const isPk = b => /picket/i.test(String(b.id) + " " + String(b.role || ""));
    const lost = l => l.filter(b => b.alive === false).length;
    const pk = ships.filter(isPk), fl = ships.filter(b => !isPk(b));
    return [["Picket ships lost (derived from final truth frame)", `${lost(pk)} of ${pk.length}`], ["Protected-fleet ships lost (derived from final truth frame)", `${lost(fl)} of ${fl.length}`]];
  }
  function summaryRows(res) {
    const rows = flatten(res.summary || {}, "", []).filter(r => r[0]);
    if (!("fleetLosses" in (res.summary || {})) && !("picketLosses" in (res.summary || {}))) for (const r of derivedCasualties(res)) rows.push([r[0], r[1], true]);
    return rows;
  }
  function groupRows(rows) {
    const out = GROUPS.map(g => ({ title: g[0], rows: [] }));
    const other = { title: "Other backend fields (no frontend label yet)", rows: [] };
    for (const r of rows) {
      const gi = r[2] ? 2 : GROUPS.findIndex(g => g[1].test(r[0].split(".")[0]));
      (gi >= 0 ? out[gi] : other).rows.push(r);
    }
    return out.concat([other]).filter(g => g.rows.length);
  }
  function renderSummary(res) {
    const s = res.summary || {};
    const missing = FIRST_KEYS.filter(k => !(k in s));
    const body = groupRows(summaryRows(res)).map(g => `<details open><summary>${esc(g.title)}</summary><table>` + g.rows.map(r => {
      const l = r[2] ? { text: r[0], known: true } : labelOf(r[0]);
      return `<tr><th title="${esc(r[0])}">${esc(l.text)}${l.known ? "" : ' <span class="muted">(unlabeled)</span>'}</th><td>${r[2] ? esc(r[1]) : rowValue(r[0], r[1])}</td></tr>`;
    }).join("") + "</table></details>").join("");
    dom.summary.innerHTML = body +
      (missing.length ? `<p class="notice warn">Model summary lacks: ${esc(missing.join(", "))}.</p>` : "") +
      `<p class="muted">Developer diagnostic: outcome counts and error metrics come from the true simulated state, in scaled model units, under this scenario's assumptions. Not calibrated; no confidence calibration is claimed.</p>`;
  }
  const KNOWN_FRAME = new Set(["time", "t", "bodies", "contacts", "windows", "beams", "pulses", "sensorCones", "blasts", "relays", "links", "relayEvents"]);
  function renderReports() {
    const res = state.result;
    if (!res) return;
    const truth = dom.showTruth.checked, h = enemyIds();
    const obs = Array.isArray(res.observations) ? res.observations : null;
    const extra = new Set();
    for (const f of res.frames || []) for (const k of Object.keys(f)) if (!KNOWN_FRAME.has(k)) extra.add(k);
    let html = "";
    if (obs) {
      const vis = obs.filter(o => truth || !(h.has(o.sourceId) || h.has(o.targetId)));
      const shown = vis.slice(0, 40);
      html += `<table><tr><th>id</th><th>source → receiver</th><th>scatter epoch</th><th>received at sensor</th><th>relay sent</th><th>delivered</th><th>controller tick</th></tr>` + shown.map(o => {
        const c = v => v == null ? "—" : fmt(v, 2);
        return `<tr><td>${esc(o.observationId != null ? o.observationId : o.id)}</td><td>${esc(o.sourceId)} → ${esc(o.receiverId)}${o.transport ? " (" + esc(o.transport) + ")" : " (local)"}</td><td>${c(o.epoch)}</td><td>${c(o.receivedAt)}</td><td>${c(o.sentAt)}</td><td>${c(o.deliveredAt)}</td><td>${c(o.controllerAt)}</td></tr>`;
      }).join("") + `</table><p class="muted">Showing ${shown.length} of ${vis.length}${obs.length > vis.length ? ` (${obs.length - vis.length} hidden: enemy source; enable Developer truth)` : ""}. Columns are only those the backend records; "—" means not applicable (local reports have no relay send). Scatter epoch is when the signal left the target; detection time is not delivery time.</p>`;
    } else html += `<p class="muted">This backend run reports no observation records.</p>`;
    if (extra.size) html += `<p class="notice warn">Frame fields not rendered by this UI: ${esc([...extra].join(", "))}.</p>`;
    dom.reports.innerHTML = html;
  }
  function renderLimits(res) {
    dom.limits.innerHTML = (res.limitations || []).map(l => `<li>${esc(l)}</li>`).join("") || "<li>None reported.</li>";
  }
  function renderCompare() {
    if (state.summaries.length < 2) { dom.compare.textContent = "Needs two completed runs."; return; }
    const [a, b] = state.summaries;
    const fa = new Map(summaryRows({ summary: a.summary, frames: [] }).filter(r => !r[2])), fb = new Map(summaryRows({ summary: b.summary, frames: [] }).filter(r => !r[2]));
    const keys = [...new Set([...fa.keys(), ...fb.keys()])];
    const changed = a.presetId !== b.presetId ? [`scenario: ${b.name} → ${a.name}`] : diffKeys(a.values, b.values).map(k => `${k}: ${fmt(b.values[k])} → ${fmt(a.values[k])}`);
    const cell = (m, k) => m.has(k) ? rowValue(k, m.get(k)) : "—";
    const delta = k => typeof fa.get(k) === "number" && typeof fb.get(k) === "number" ? fmt(fa.get(k) - fb.get(k)) : "";
    const grouped = groupRows(keys.map(k => [k]));
    dom.compare.innerHTML = `<p>Changed: ${changed.length ? esc(changed.join("; ")) : "nothing (identical parameters)"}</p>` +
      grouped.map(g => `<details open><summary>${esc(g.title)}</summary><table><tr><th></th><th>Previous</th><th>Latest</th><th>Δ</th></tr>` +
        g.rows.map(r => `<tr><th title="${esc(r[0])}">${esc(labelOf(r[0]).text)}</th><td>${cell(fb, r[0])}</td><td>${cell(fa, r[0])}</td><td>${delta(r[0])}</td></tr>`).join("") + "</table></details>").join("");
  }

  function renderState() {
    const f = state.result && state.result.frames[state.idx];
    if (!f) return;
    const truth = dom.showTruth.checked;
    const rows = [];
    for (const b of f.bodies || []) {
      if (!bFriendly(b) && !truth) continue;
      const sh = b.shield;
      const cap = sh ? num(sh.cap, sh.capacity) : undefined;
      const mods = (b.modules || []).map(m => `${esc(m.type || m.id)} ${fmt(m.hp, 2)}/${fmt(m.maxHp, 2)}`).join(", ");
      rows.push(`<tr><td>${esc(b.id)}${bFriendly(b) ? "" : " <span class='muted'>(truth)</span>"}</td><td>${b.alive === false ? "destroyed" : esc(b.kind || "")}</td><td>${sh ? "shield " + fmt(cap, 1) + "/" + fmt(num(sh.max, sh.maxCapacity), 1) : ""}</td><td>${mods}</td></tr>`);
    }
    const cs = [];
    for (const k of f.contacts || []) {
      const pos = num(k.x) === undefined ? "bearing-only" : `(${fmt(k.x, 1)}, ${fmt(k.y, 1)}) ±${fmt(num(k.positionSigma, k.sigmaM), 1)}`;
      cs.push(`<tr><td>${esc(k.id)}</td><td>${esc(k.kind || k.state || "")}</td><td>${pos}</td><td>track score ${fmt(k.confidence, 2)}</td></tr>`);
    }
    dom.state.innerHTML = `<details open><summary>Assets at t = ${fmtT(fT(f))}</summary><table>${rows.join("")}</table></details>` +
      `<details open><summary>Defender contacts (estimates)</summary><table>${cs.join("") || "<tr><td class='muted'>none</td></tr>"}</table>` +
      `<p class="muted">Scores are uncalibrated model estimates under the tracker's noise model, not probabilities measured against reality.</p></details>`;
  }

  const PAGE = 100;
  let visibleEvents = [], hiddenCount = 0, evPage = 0, pageRows = [];
  const enemyIds = () => new Set([...trails].filter(([, t]) => !t.friendly).map(([id]) => id));
  const enemyOnly = e => { const h = enemyIds(); return h.has(e.bodyId) || (h.has(evActor(e)) && e.bodyId == null); };
  function renderEventFilter() {
    const types = [...new Set((state.result.events || []).map(e => e.type))].sort();
    dom.evFilter.innerHTML = `<option value="">All events (debug types hidden)</option>` + types.map(t => `<option value="${esc(t)}">${esc(t)}${DEBUG_EVENTS.has(t) ? " (debug)" : ""}</option>`).join("");
    evPage = 0;
  }
  const DEBUG_EVENTS = new Set(["fire-inhibited", "coordination-sent", "coordination-delivered"]);
  function collectEvents() {
    const flt = dom.evFilter.value, truth = dom.showTruth.checked, h = enemyIds();
    hiddenCount = 0;
    visibleEvents = [];
    for (const e of state.result.events || []) {
      if (flt && e.type !== flt) continue;
      if (!flt && DEBUG_EVENTS.has(e.type)) continue;
      if (!truth && enemyOnly(e)) { hiddenCount++; continue; }
      visibleEvents.push(e);
    }
    return h;
  }
  function renderEvents() {
    const h = collectEvents(), truth = dom.showTruth.checked;
    const pages = Math.max(1, Math.ceil(visibleEvents.length / PAGE));
    evPage = Math.max(0, Math.min(pages - 1, evPage));
    const from = evPage * PAGE, list = visibleEvents.slice(from, from + PAGE);
    pageRows = list;
    dom.evBody.innerHTML = list.map((e, i) => {
      const bits = [];
      for (const k of ["confidence", "hitProbability", "priority"]) if (e[k] != null) bits.push(`${k === "confidence" ? "confidence score" : k === "hitProbability" ? "hit score" : k} ${fmt(e[k], 2)}`);
      const actor = evActor(e), redact = !truth && h.has(actor);
      const skip = new Set(["actorId", "bodyId", "contactId", "x", "y", "offset", "width", "reason", "confidence", "hitProbability", "priority"]);
      const d = e.detail && !redact ? Object.keys(e.detail).filter(k => !skip.has(k)).slice(0, state.mode !== "preset" ? 14 : 4).map(k => `${k} ${e.detail[k] !== null && typeof e.detail[k] === "object" ? compact(e.detail[k], 240) : fmt(e.detail[k], 2)}`).join(", ") : "";
      const tgt = e.contactId != null ? " → contact " + e.contactId : e.bodyId != null ? " → " + e.bodyId : "";
      return `<tr data-i="${i}" class="future"><td>${fmtT(evT(e))}</td><td style="color:${evColor(e)}">${esc(e.type)}</td><td>${esc(redact ? "enemy (id hidden)" : actor || "")}${esc(tgt)}</td><td>${esc(e.reason || "")} ${esc(bits.join(", "))} ${esc(d)}</td></tr>`;
    }).join("");
    const last = visibleEvents.length ? Math.min(visibleEvents.length, from + PAGE) : 0;
    dom.evRange.textContent = `Events ${visibleEvents.length ? from + 1 : 0}–${last} of ${visibleEvents.length}` +
      (hiddenCount ? ` · ${hiddenCount} enemy-truth events hidden (enable Developer truth)` : "") + ` · page ${evPage + 1}/${pages}`;
    dom.evPrev.disabled = evPage <= 0;
    dom.evNext.disabled = evPage >= pages - 1;
    markEvents(true);
  }
  function markEvents(skipFollow) {
    if (!state.result) return;
    const t = state.playT;
    if (!skipFollow && dom.evFollow.checked && visibleEvents.length) {
      let c = visibleEvents.findIndex(e => evT(e) > t);
      if (c < 0) c = visibleEvents.length;
      const want = Math.floor(Math.max(0, c - 1) / PAGE);
      if (want !== evPage) { evPage = want; return renderEvents(); }
    }
    const rows = dom.evBody.children || [];
    for (let i = 0; i < rows.length && i < pageRows.length; i++) {
      const row = rows[i];
      if (row && row.className !== undefined) row.className = evT(pageRows[i]) <= t ? "past" : "future";
    }
  }

  // ---------- saved presets ----------
  function loadSaved() {
    try { return JSON.parse(localStorage.getItem(STORE_KEY) || "{}") || {}; } catch (e) { return {}; }
  }
  function storeSaved(o) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(o)); return true; } catch (e) { dom.runState.textContent = "Could not save (storage unavailable)."; return false; }
  }
  function renderSaved() {
    const o = loadSaved();
    dom.saved.innerHTML = Object.keys(o).sort().map(n => `<option>${esc(n)}</option>`).join("");
  }


  // ---------- plan match mode ----------
  const pd = {};
  for (const id of ["modeSel", "planPanel", "planMatch", "planErr", "planDef", "planAtk", "planRatio", "planPolicy", "planSeed", "planControl", "planSweepBudget", "planSweepPolicy", "planFire",
    "briefDef", "briefAtk", "planOutcome", "planAdvOut", "planPolicyView", "planSweep", "planLegacyNote", "planFairNote", "paramsPanel", "diag", "planAdv", "presetWrap", "stageTitle", "evPanel"]) pd[id] = $(id);
  const RATIOS = [0.5, 1, 2, 4];
  const TIER_NAME = { 0.5: "Defensive advantage", 1: "Parity", 2: "Attacker advantage", 4: "Overwhelming" };
  const POLICY_ENUM = ["time-to-impact", "threat-utility", "weighted-threat"];
  const POLICY_LABEL = { "time-to-impact": "TTI (time-to-impact)", "threat-utility": "Utility (threat-utility)", "weighted-threat": "Weighted (weighted-threat, seeded)" };
  const compact = (v, n = 200) => { let t; try { t = JSON.stringify(v); } catch (e) { t = String(v); } t = t === undefined ? "—" : t; return t.length > n ? t.slice(0, n) + "…" : t; };
  const planCat = { def: [], atk: [], error: null, policies: [], spend: new Map(), cats: {} };
  const isFair = () => state.mode === "fair";
  const FAIR_DURATION = 120;
  const AP = () => window.AttackPlans || {};

  function normalizeCatalog(globalName, listKeys, label) {
    const g = window[globalName];
    if (!g) throw new Error(`${label} catalog not loaded: global ${globalName} is missing (check that ${globalName === "DefensePlans" ? "defense-plans.js" : "attack-plans.js"} exists next to this page).`);
    let arr = Array.isArray(g) ? g : null;
    for (const k of listKeys) if (!arr && g[k] && typeof g[k] === "object") arr = Array.isArray(g[k]) ? g[k] : Object.values(g[k]);
    if (!arr) throw new Error(`${label} catalog ${globalName} exposes none of: ${listKeys.join(", ")}.`);
    if (!arr.length) throw new Error(`${label} catalog ${globalName} is empty.`);
    const seen = new Set();
    for (const e of arr) {
      if (!e || typeof e.id !== "string" || !e.id) throw new Error(`${label} catalog entry without a string id: ${compact(e, 80)}`);
      if (seen.has(e.id)) throw new Error(`${label} catalog has duplicate id ${e.id}.`);
      seen.add(e.id);
    }
    return arr;
  }
  function loadFairCatalog() {
    if (typeof CM.createFairScenario !== "function") throw new Error("combat-model.js does not provide CombatModel.createFairScenario.");
    if (!window.FairCombat || typeof window.FairCombat.commandFor !== "function") throw new Error("fair-combat.js not loaded: global FairCombat.commandFor is missing.");
    const g = window.FairPlans;
    if (!g) throw new Error("fair-plans.js not loaded: global FairPlans is missing (it must sit next to this page).");
    const chk = (arr, label) => { if (!Array.isArray(arr) || !arr.length) throw new Error(`FairPlans.${label} is missing or empty.`); return arr; };
    return { def: chk(g.DEFENSE_PLANS, "DEFENSE_PLANS"), atk: chk(g.ATTACK_PLANS, "ATTACK_PLANS"), error: null };
  }
  function useCatalog(kind) {
    const c = planCat.cats[kind] || { def: [], atk: [], error: "Catalog not loaded." };
    planCat.def = c.def; planCat.atk = c.atk; planCat.error = c.error;
  }
  function fillPlanSelects() {
    const opt = (v, l) => `<option value="${esc(v)}">${esc(l)}</option>`;
    pd.planDef.innerHTML = planCat.def.map(d => opt(d.id, d.name || d.id)).join("");
    pd.planAtk.innerHTML = planCat.atk.map(a => opt(a.id, a.name || a.id)).join("");
    if (!planCat.error) {
      fillMatchSelect();
      const first = curatedPairs()[0];
      if (first) { pd.planAtk.value = first[0].id; pd.planDef.value = first[1].id; }
      syncMatchFromPair();
    }
  }
  function policiesFromBackend() {
    const row = (Array.isArray(CM.PARAMETER_SCHEMA) ? CM.PARAMETER_SCHEMA : []).find(p => p && p.key === "priority");
    const opts = row && Array.isArray(row.options) ? row.options.map(o => typeof o === "object" ? o.value : o) : Array.isArray(CM.FIRE_POLICIES) ? CM.FIRE_POLICIES : [];
    const miss = POLICY_ENUM.filter(p => !opts.includes(p));
    if (miss.length) throw new Error("Backend fire-policy enum lacks: " + miss.join(", "));
    return POLICY_ENUM;
  }

  const sel = (list, id) => list.find(x => x.id === id);
  const matchKey = (a, d) => a + "|" + d;
  const defsFor = a => isFair() ? planCat.def : (Array.isArray(a.targetDefenseIds) ? a.targetDefenseIds : []).map(t => sel(planCat.def, t)).filter(Boolean);
  function curatedPairs() {
    const out = [];
    for (const a of planCat.atk) for (const d of defsFor(a)) out.push([a, d]);
    return out;
  }
  function fillMatchSelect() {
    const o = (v, l) => `<option value="${esc(v)}">${esc(l)}</option>`;
    let h = "";
    for (const a of planCat.atk) {
      const ds = defsFor(a);
      if (ds.length) h += `<optgroup label="${esc(a.name || a.id)}">${ds.map(d => o(matchKey(a.id, d.id), (a.name || a.id) + " vs " + (d.name || d.id))).join("")}</optgroup>`;
    }
    h += o("custom", "Custom pairing (set in Advanced)");
    pd.planMatch.innerHTML = h;
  }
  function syncMatchFromPair() {
    const k = matchKey(pd.planAtk.value, pd.planDef.value);
    pd.planMatch.value = curatedPairs().some(([a, d]) => matchKey(a.id, d.id) === k) ? k : "custom";
  }

  function initPlanUi() {
    pd.modeSel.addEventListener("change", () => setMode(pd.modeSel.value));
    pd.planMatch.addEventListener("change", () => {
      const v = pd.planMatch.value;
      if (v !== "custom") { const [a, d] = v.split("|"); pd.planAtk.value = a; pd.planDef.value = d; }
      onPlanSelection();
    });
    for (const id of ["planDef", "planAtk"]) pd[id].addEventListener("change", () => { syncMatchFromPair(); onPlanSelection(); });
    for (const id of ["planRatio", "planPolicy", "planControl"]) pd[id].addEventListener("change", onPlanSelection);
    pd.planSeed.addEventListener("input", onPlanSelection);
    pd.planSweepBudget.addEventListener("click", () => sweep("budget"));
    pd.planSweepPolicy.addEventListener("click", () => sweep("policy"));
    pd.planFire.addEventListener("click", () => {
      if (!state.result) return;
      if (![...(dom.evFilter.options || [])].some(o => o.value === "fire")) return;
      pd.evPanel.open = true;
      dom.evFilter.value = "fire"; evPage = 0; renderEvents();
    });
    try { planCat.cats.fair = loadFairCatalog(); } catch (e) { planCat.cats.fair = { def: [], atk: [], error: e.message || String(e) }; }
    try {
      if (typeof CM.createPlanScenario !== "function") throw new Error("combat-model.js does not provide CombatModel.createPlanScenario.");
      planCat.cats.plan = { def: normalizeCatalog("DefensePlans", ["DEFENSE_PLANS", "plans", "defenses", "catalog"], "Defense"), atk: normalizeCatalog("AttackPlans", ["ATTACK_PLANS", "plans", "attacks", "catalog"], "Attack"), error: null };
      planCat.policies = policiesFromBackend();
    } catch (e) { planCat.cats.plan = { def: [], atk: [], error: e.message || String(e) }; }
    pd.planPolicy.innerHTML = planCat.policies.map(p => `<option value="${esc(p)}">${esc(POLICY_LABEL[p] || p)}</option>`).join("");
    if (planCat.policies.length) pd.planPolicy.value = "time-to-impact";
    pd.planRatio.value = "1";
  }
  function setMode(m) {
    state.mode = m === "plan" || m === "fair" ? m : "preset";
    pd.modeSel.value = state.mode;
    const plan = state.mode !== "preset";
    if (plan) { useCatalog(state.mode); fillPlanSelects(); }
    pd.planLegacyNote.hidden = state.mode !== "plan";
    pd.planFairNote.hidden = state.mode !== "fair";
    pd.planPolicy.disabled = pd.planSweepPolicy.disabled = isFair();
    pd.planPanel.hidden = !plan;
    pd.paramsPanel.hidden = plan;
    dom.info.parentNode.hidden = plan;
    pd.diag.open = !plan;
    pd.evPanel.open = !plan;
    pd.presetWrap.hidden = plan;
    pd.stageTitle.textContent = plan ? (isFair() ? "Fair terminal match" : "Plan match (legacy)") : "Preset lab (advanced)";
    dom.preset.disabled = plan;
    for (const id of ["reset", "save", "load", "del"]) dom[id].disabled = plan;
    dom.run.textContent = plan ? "Run & watch" : "Run";
    dom.run.title = plan ? "Simulate the prepared match exactly as briefed, then replay it automatically." : "Simulate with the staged parameters. Edits do not take effect until you press this.";
    if (plan) { resetStage(); preparePlan(); } else { renderInfo(); resetStage(); }
    dom.run.disabled = plan && (!!planCat.error || !state.plan || !!state.plan.error);
    updateDirty();
  }
  function stagedPlan() {
    return { catalog: state.mode, defense: pd.planDef.value, attack: pd.planAtk.value, ratio: +pd.planRatio.value, policy: pd.planPolicy.value,
      seed: parseFloat(pd.planSeed.value), control: !!pd.planControl.checked };
  }
  // Selection change: briefing is rebuilt and any displayed run is cleared so they can never disagree.
  function onPlanSelection() {
    resetStage();
    preparePlan();
    dom.run.disabled = !!planCat.error || !state.plan || !!state.plan.error;
    updateDirty();
  }
  function resetStage() {
    if (state.ctrl) state.ctrl.abort();
    state.token++;
    state.running = false;
    state.playing = false;
    state.result = null; state.shown = null; state.summaries = [];
    state.idx = 0; state.playT = 0; state.selected = null;
    trails = new Map(); shotList = [];
    dom.cancel.disabled = true; dom.progress.hidden = true; dom.play.disabled = true; dom.play.textContent = "Play";
    dom.scrub.disabled = true; dom.scrub.value = "0"; dom.scrub.max = "0";
    dom.runState.textContent = state.mode !== "preset" ? "Prepared; press Run & watch." : "";
    dom.timeOut.textContent = "t = —";
    for (const k of ["evBody", "reports", "summary", "state", "compare"]) dom[k].innerHTML = "";
    dom.evRange.textContent = ""; dom.limits.innerHTML = "";
    visibleEvents = []; pageRows = [];
    pd.planOutcome.innerHTML = ""; pd.planAdvOut.innerHTML = ""; pd.planPolicyView.innerHTML = ""; pd.planSweep.innerHTML = "";
    document.body.setAttribute("aria-busy", "false");
    draw();
  }
  function showPlanErr(msg, cls) { pd.planErr.innerHTML = msg ? `<div class="notice ${cls || "bad"}">${esc(msg)}</div>` : ""; }

  const ledgerOf = (cfg, res) => (cfg && cfg.resourceLedger) || (res && res.scenario && res.scenario.resourceLedger) || (res && res.summary && res.summary.resourceLedger) || null;
  function validatePlan(st) {
    if (planCat.error) throw new Error("Plan catalogs unavailable: " + planCat.error);
    if (!sel(planCat.def, st.defense)) throw new Error("Unknown defense id: " + st.defense);
    if (!sel(planCat.atk, st.attack)) throw new Error("Unknown attack id: " + st.attack);
    if (!RATIOS.includes(st.ratio)) throw new Error("Budget tier must be one of " + RATIOS.join(", "));
    if (!isFair() && !planCat.policies.includes(st.policy)) throw new Error("Unknown fire policy: " + st.policy);
    if (!Number.isInteger(st.seed) || st.seed < 0) throw new Error("Seed must be a nonnegative integer.");
  }
  // Cost of one complete vehicle pack with the engine's own catalog; a funded probe of any authored attack.
  function packCost(atk) {
    const cat = CM.MODULE_CATALOG;
    if (!cat || !Array.isArray(atk.vehicles) || !atk.vehicles.length) throw new Error(`Attack ${atk.id} has no vehicle pattern or the engine exports no MODULE_CATALOG.`);
    const ap = AP();
    return atk.vehicles.reduce((n, v) => n + (typeof ap.vehicleCost === "function" ? ap.vehicleCost(v, cat) :
      cat.hull.points + cat.drive.points + (v.armed ? cat.warhead.points : 0) + (v.shield ? cat.shield.points : 0) + (v.deceptionMode !== "none" ? cat.deceiver.points : 0)), 0);
  }
  // The defender's bill is independent of the attack; probe once per defense with an explicitly funded full pack.
  function defenderSpend(def, atk, seed) {
    if (planCat.spend.has(def.id)) return planCat.spend.get(def.id);
    const probe = CM.createPlanScenario(def, atk, { seed, attackBudgetPoints: packCost(atk) });
    const led = ledgerOf(probe, null), spend = led && led.defender && led.defender.spentPoints;
    if (!(typeof spend === "number" && spend > 0)) throw new Error("Backend did not report resourceLedger.defender.spentPoints; cannot derive the attack allowance.");
    planCat.spend.set(def.id, spend);
    return spend;
  }
  function buildPlan(st, ratio, policy, extra) {
    const def = sel(planCat.def, st.defense), atk = sel(planCat.atk, st.attack);
    if (isFair()) {
      const config = CM.createFairScenario(def, atk, Object.assign({ seed: st.seed, budgetRatio: ratio, duration: FAIR_DURATION }, extra || {}));
      const led = ledgerOf(config, null);
      return { config, budget: led && led.attacker && led.attacker.budgetPoints, spend: led && led.defender && led.defender.budgetPoints };
    }
    const spend = defenderSpend(def, atk, st.seed);
    const budget = typeof AP().budgetFor === "function" ? AP().budgetFor(spend, { ratio }) : Math.floor(spend * ratio);
    const config = CM.createPlanScenario(def, atk, Object.assign({ seed: st.seed, policyOverride: policy, attackBudgetPoints: budget }, extra || {}));
    return { config, budget, spend };
  }

  // ---------- briefings ----------
  const PLURAL = { hull: "hulls", drive: "drives", warhead: "warheads", sensor: "sensors", laser: "lasers", shield: "shields", deceiver: "deceivers", "quantum-endpoint": "quantum endpoints" };
  const nodesOf = side => (side && (side.bodies || side.nodes)) || [];
  function totalsOf(side) {
    const t = {};
    for (const n of nodesOf(side)) for (const [k, v] of Object.entries(n.installed || {})) t[k] = (t[k] || 0) + v;
    return t;
  }
  const countText = t => Object.entries(t).filter(([k]) => k !== "hull").map(([k, v]) => `${v} ${v === 1 ? k.replace("quantum-endpoint", "quantum endpoint") : (PLURAL[k] || k + "s")}`).join(", ") || "nothing";
  const deg = r => `${r >= 0 ? "+" : "−"}${Math.abs(r * RAD).toFixed(0)}°`;
  function vehicleTraits(v) {
    const b = [v.armed ? "armed warhead" : "unarmed decoy"];
    if (v.shield) b.push(Math.abs(v.shieldFacingOffset || 0) > 2 ? "aft-facing shield" : "front-facing shield");
    if (v.deceptionMode && v.deceptionMode !== "none") b.push(v.deceptionMode);
    if (v.maneuver === "jink") b.push("jinking");
    return b.join(", ");
  }
  function preparePlan() {
    state.plan = null;
    pd.briefDef.innerHTML = pd.briefAtk.innerHTML = "";
    if (planCat.error) { showPlanErr(`Plan catalogs unavailable: ${planCat.error} Plan mode will not run and there is no fallback to a no-attack scenario. Preset lab is unaffected.`); return; }
    const st = stagedPlan();
    try {
      validatePlan(st);
      const built = buildPlan(st, st.ratio, isFair() ? undefined : st.policy);
      state.plan = Object.assign({ st, key: compact(st, 400) }, built);
      showPlanErr("");
      renderBriefings(state.plan);
    } catch (e) {
      state.plan = { st, error: e.message || String(e) };
      showPlanErr(state.plan.error);
    }
  }
  const COMMS = {
    local: "local only: each ship uses only its own sensors, with no sharing between ships.",
    em: "EM relay: reports travel at light speed from the sending ship, so they arrive late.",
    quantum: "quantum link: removes relay transit delay only (two paid endpoints); sensing and processing delays remain.",
  };
  const commsText = d => { const k = d && d.config && d.config.reportLink; return COMMS[k] || (k ? String(k) : "not declared by catalog"); };
  const modsText = m => {
    const t = {};
    if (Array.isArray(m)) for (const x of m) { const k = typeof x === "string" ? x : x.type; t[k] = (t[k] || 0) + (typeof x === "string" ? 1 : x.count || 1); }
    else for (const [k, v] of Object.entries(m || {})) t[k] = v;
    return countText(t);
  };
  const ORDER = { first: "the first contact", grouped: "preferring grouped contacts", larger: "preferring contacts whose measured silhouette looks larger (an uncertain active-sensor estimate, never true size; falls back to the first contact when unresolved)" };
  function standingText(o) {
    if (!o) return "has no standing order";
    return `launches on the first contact with confidence ≥ ${fmt(o.confidence)}, ${ORDER[o.priority] || o.priority}; the released craft then guides on its own sensor`;
  }
  const shortId = id => {
    const last = String(id).replace(/^fair:(defense|attack):/, "").split(":").slice(1).join(":") || String(id).replace(/^fair:(defense|attack):/, "");
    return last === "objective" ? "Objective ship" : last.replace(/-/g, " ").replace(/^./, c => c.toUpperCase());
  };
  function renderFairBriefings(pl) {
    const cfg = pl.config, led = ledgerOf(cfg, null), st = pl.st;
    const d = sel(planCat.def, st.defense), a = sel(planCat.atk, st.attack);
    const dl = led.defender, al = led.attacker, fs = cfg.fairStudy || {}, pp = fs.publicPrior || {};
    const bodies = cfg.bodies || [], enemy = bodies.filter(b => b.team === "enemy"), friendly = bodies.filter(b => b.team === "friendly");
    const armedAttack = enemy.some(b => b.modules.some(m => m.type === "warhead"));
    const mism = [];
    if (nodesOf(al).length !== enemy.length) mism.push(`attacker ledger lists ${nodesOf(al).length} craft but the run has ${enemy.length}`);
    if (nodesOf(dl).length !== friendly.length) mism.push(`defender ledger lists ${nodesOf(dl).length} ships but the run has ${friendly.length}`);
    const used = x => x.unspentPoints > 0 ? ` · <b>${fmt(x.unspentPoints)} unused</b>` : "";
    const links = cfg.reportLinkByTeam || {};
    const linkTxt = k => COMMS[k] || String(k || "not declared");
    const ships = nodesOf(dl).map(n => {
      const rs = Array.isArray(n.payloads) ? n.payloads : [];
      const body = friendly.find(b => b.id === n.id);
      const assignment = body && ["conceal", "displace"].includes(body.deceptionMode) ?
        ` Signal order: ${body.deceptionMode} ${body.deceptionTargetId === body.id ? "itself" : shortId(body.deceptionTargetId)}, fixed heading ${deg(body.deceptionHeading)}, full arc ${fmt(cfg.deceptionWidth * RAD, 0)}°; only otherwise detectable returns to observers in that sector.` : "";
      return `<li><b>${esc(shortId(n.id))}</b>: ${esc(countText(n.installed || {}))} (${fmt(n.points)} pts${rs.length ? " incl. reserve" : ""})${esc(assignment)}` + (rs.length ? `<ul>${rs.map(r => `<li>Reserve interceptor (carried, not forward-deployed): ${esc(countText(r.installed || {}))}, ${fmt(r.points)} pts. It ${esc(standingText(r.standingOrder))}.</li>`).join("")}</ul>` : "") + `</li>`;
    }).join("");
    pd.briefDef.innerHTML = `<h3>Defender: ${esc(d.name || d.id)}</h3>` +
      `<p>Spent <b>${fmt(dl.spentPoints)}</b> of ${fmt(dl.budgetPoints)} points${used(dl)}.</p><ul>${ships}</ul>` +
      `<p><b>Communications:</b> ${esc(linkTxt(links.friendly))}</p><p>${esc(d.description || "")}</p>`;
    const per = new Map();
    for (const n of nodesOf(al)) { const k = JSON.stringify(n.installed || {}); const e = per.get(k) || { n: 0, inst: n.installed }; e.n++; per.set(k, e); }
    const veh = fs.procurement ? fs.procurement.vehicles : Array.isArray(a.vehicles) ? a.vehicles : Array.isArray(a.units) ? a.units : [];
    const tactic = veh.map(v => {
      const bits = [];
      if (v.approachAngle) bits.push(`approach ${deg(v.approachAngle)} from the broad axis`);
      if (v.maneuver && v.maneuver !== "none") bits.push(v.maneuver);
      if (v.deceptionMode && v.deceptionMode !== "none") bits.push(v.deceptionMode);
      return `${v.id}: ${modsText(v.modules)}${bits.length ? " — " + bits.join(", ") : ""}`;
    }).join("; ");
    pd.briefAtk.innerHTML = `<h3>Attacker: ${esc(a.name || a.id)}</h3>` +
      `<p>Bought ${[...per.values()].map(e => `<b>${e.n} craft, each with:</b> ${esc(countText(e.inst || {}))}`).join("; ") || "<b>nothing</b>"}; spent <b>${fmt(al.spentPoints)}</b> of ${fmt(al.budgetPoints)} allowed (${esc(TIER_NAME[st.ratio] || "tier")}: ${fmt(st.ratio)}× the defender's ${fmt(pl.spend)})${used(al)}${al.capped ? " · capped at 24 attackers" : ""}.</p>` +
      `<p><b>Fleet totals:</b> ${esc(countText(totalsOf(al)))}.</p>` +
      `<p><b>Plan:</b> ${esc(fs.procurement && fs.procurement.authored ? fs.procurement.description : `${tactic}. ${a.description || ""}`)}</p>` +
      `<p><b>Knows:</b> only a coarse region${pp.center ? ` around (${fmt(pp.center.x, 0)}, ${fmt(pp.center.y, 0)}) ±${fmt(pp.halfExtent && pp.halfExtent.x, 0)}` : ""}${pp.arrivalTime != null ? `, arrival near ${fmt(pp.arrivalTime, 0)} ±${fmt(pp.timeHalfWidth, 0)} s` : ""}, a broad approach axis, and what its own paid sensors deliver. <b>Does not know</b> the fleet's true position, velocity or future moves. Sensorless support follows precommitted orders, not free target guidance.</p>` +
      `<p><b>Communications:</b> ${esc(linkTxt(links.enemy))}${cfg.shareSensorReportsByTeam && cfg.shareSensorReportsByTeam.enemy === false ? `${armedAttack ? "Missile commitments and maneuver capability are shared. " : ""}Raw sensor exposures are not shared; each craft acquires locally.` : ""}</p>` +
      (armedAttack ? `<p><b>Warhead fuses:</b> contact plus integral short-range proximity detector (${fmt(cfg.proximityRange)} units; arms ${fmt(cfg.proximityArmingDelay)} s after release). Local friendly identification prevents friendly triggering, not friendly blast damage.</p>` : "") +
      `<details><summary>Notes and limits</summary><p class="muted">Exact ledger IDs: ${esc([...nodesOf(dl), ...nodesOf(al)].map(n => n.id).join(", "))}.</p><ul>${(Array.isArray(d.notes) ? d.notes : []).map(n => `<li>${esc(n)}</li>`).join("")}</ul>` +
      `<p>Module points: ${esc(Object.entries(window.FairPlans.MODULE_COSTS).filter(([name]) => name !== "hull").map(([name, points]) => `${name}: ${points}`).join("; "))}. Vessels themselves are free. Current authored packages spend their full allowances; custom fleets and saved player drafts may underspend.</p>` +
      `<p class="muted">Costs are provisional and scores are uncalibrated. All coordinates and decisions come from delivered estimates; contact size and grouping preferences are observational estimates, not true labels. These are representative candidates: any implemented module may be bought by either side through the API. Reserve launches appear in the event log as "payload-launched". Developer truth is a lab/postmortem view, not what a player would see.</p></details>` +
      (mism.length ? `<div class="notice bad">Briefing/run mismatch: ${esc(mism.join("; "))}.</div>` : "");
  }
  function renderBriefings(pl) {
    if (isFair()) return renderFairBriefings(pl);
    const cfg = pl.config, led = ledgerOf(cfg, null), st = pl.st;
    const d = sel(planCat.def, st.defense), a = sel(planCat.atk, st.attack);
    const dl = led.defender, al = led.attacker;
    const bodies = cfg.bodies || [], enemy = bodies.filter(b => b.team === "enemy"), friendly = bodies.filter(b => b.team === "friendly");
    const missions = Array.isArray(cfg.missions) ? cfg.missions : [];
    const mism = [];
    if (nodesOf(al).length !== enemy.length) mism.push(`attacker ledger lists ${nodesOf(al).length} vehicles but the run has ${enemy.length} enemy bodies`);
    if (nodesOf(dl).length !== friendly.length) mism.push(`defender ledger lists ${nodesOf(dl).length} nodes but the run has ${friendly.length} friendly bodies`);
    const used = x => x.unspentPoints > 0 ? ` · <b>${fmt(x.unspentPoints)} unused</b>` : "";
    pd.briefDef.innerHTML = `<h3>Defender: ${esc(d.name || d.id)}</h3>` +
      `<p>Bought <b>${esc(countText(totalsOf(dl)))}</b> across ${nodesOf(dl).length} ships; spent <b>${fmt(dl.spentPoints)}</b> of ${fmt(dl.budgetPoints)} points${used(dl)}.</p>` +
      `<p><b>Communications:</b> ${esc(commsText(d))}</p>` +
      `<p>${esc(d.description || "")}</p>`;
    const tpl = new Map();
    for (const m of missions) {
      const k = m.templateId || m.bodyId;
      const e = tpl.get(k) || { n: 0, t: m.impactAt };
      e.n++; tpl.set(k, e);
    }
    const rows = (Array.isArray(a.vehicles) ? a.vehicles : []).filter(v => tpl.has(v.id)).map(v =>
      `<tr><td>${esc(v.id)}</td><td>×${tpl.get(v.id).n}</td><td>${esc(vehicleTraits(v))}</td><td>${deg(v.approachAngle || 0)} off the standard lane, arrives ~${fmt(v.impactTime, 0)} s</td></tr>`).join("");
    const pattern = Array.isArray(a.vehicles) ? a.vehicles : [];
    const bought = pattern.filter(v => tpl.has(v.id)), unfunded = pattern.filter(v => !tpl.has(v.id));
    const arr = missions.map(m => m.impactAt).filter(t => typeof t === "number");
    const ang = bought.map(v => v.approachAngle || 0);
    const actual = bought.map(v => `${tpl.get(v.id).n} × ${vehicleTraits(v)}`).join("; ") +
      (arr.length ? `; arriving ~${fmt(Math.min(...arr), 0)}–${fmt(Math.max(...arr), 0)} s` : "") +
      (ang.length ? `, launch bearings ${deg(Math.min(...ang))} to ${deg(Math.max(...ang))} off the standard lane.` : ".");
    const pack = al.partialPackVehicles ? ` Last pack is partial (${fmt(al.partialPackVehicles)} vehicles).` : "";
    const tier = TIER_NAME[st.ratio] || "tier";
    pd.briefAtk.innerHTML = `<h3>Attacker: ${esc(a.name || a.id)}</h3>` +
      `<p>Bought <b>${esc(countText(totalsOf(al)))}</b> in ${fmt(al.vehicleCount != null ? al.vehicleCount : enemy.length)} vehicles; spent <b>${fmt(al.spentPoints)}</b> of ${fmt(al.budgetPoints)} allowed (${esc(tier)}: ${fmt(st.ratio)}× the defender's ${fmt(pl.spend)})${used(al)}${al.capped ? " · capped at 24 attackers" : ""}.${esc(pack)}</p>` +
      `<p><b>This run:</b> ${esc(actual)}</p>` +
      `<p class="muted">Attacker knowledge: ${esc(a.knowledgeBasis || "not declared by catalog")}. Legacy catalog: courses are pre-solved (free precision), not a paid-seeker fair mode.</p>` +
      `<details><summary>Vehicle manifest and design notes</summary>` +
      (unfunded.length ? `<p class="muted">Not funded at this tier: ${esc(unfunded.map(v => v.id).join(", "))}.</p>` : "") +
      `<p class="muted">Full authored pattern${unfunded.length ? " (parts of it are NOT in this run)" : ""}: ${esc(a.description || "")}</p>` +
      (rows ? `<table><tr><th>Vehicle</th><th>Count</th><th>Kind</th><th>Approach</th></tr>${rows}</table>` : "") +
      `<p class="muted">Idea: ${esc(a.hypothesis || "not declared by catalog")}</p>` +
      `<p class="muted">Attack authorship: ${esc(AP().AUTHOR || a.author || "Opus 5.5")} · defense layouts authored by the parent agent · point costs are provisional.</p></details>` +
      (mism.length ? `<div class="notice bad">Briefing/run mismatch: ${esc(mism.join("; "))}.</div>` : "");
  }

  // ---------- running ----------
  function runPlanMatch() {
    if (state.ctrl) state.ctrl.abort();
    if (!state.plan || state.plan.error) { showPlanErr(state.plan ? state.plan.error : "Nothing prepared."); return; }
    const pl = state.plan, st = pl.st;
    showPlanErr("");
    const token = ++state.token;
    const ctrl = typeof AbortController === "function" ? new AbortController() : { signal: undefined, abort() {} };
    state.ctrl = ctrl;
    state.playing = false;
    setBusy(true, "Simulating the briefed match…");
    const opts = { signal: ctrl.signal, yieldMs: 8 };
    if (isFair()) opts.guidanceController = window.FairCombat.commandFor;
    (async () => {
      const res = await CM.runScenarioAsync(pl.config, Object.assign({ onProgress: f => { if (token === state.token) dom.progress.value = f * (st.control ? 0.7 : 1); } }, opts));
      let control = null, controlErr = null;
      if (st.control) {
        try {
          const cb = buildPlan(st, st.ratio, isFair() ? undefined : st.policy, { noDefense: true });
          control = await CM.runScenarioAsync(cb.config, Object.assign({ onProgress: f => { if (token === state.token) dom.progress.value = 0.7 + 0.3 * f; } }, opts));
        } catch (e) { if (e && e.name === "AbortError") throw e; controlErr = e.message || String(e); }
      }
      return { res, control, controlErr };
    })().then(o => {
      if (token !== state.token) return;
      publish(o.res, st, "plan", `${st.defense} vs ${st.attack}`, { st, built: pl, control: o.control, controlErr: o.controlErr });
    }).catch(e => {
      if (token !== state.token) return;
      if (e && e.name === "AbortError") return setBusy(false, "Cancelled.");
      setBusy(false, "Plan run failed.");
      showPlanErr(e && e.message || String(e));
    });
  }

  function casualties(res) {
    const s = res.summary || {};
    if ("fleetLosses" in s || "picketLosses" in s) return { fleet: s.fleetLosses, picket: s.picketLosses };
    const d = derivedCasualties(res);
    return { fleet: d[1] && d[1][1], picket: d[0] && d[0][1], derived: true };
  }
  const yn = v => v === undefined ? "not reported" : v ? "yes" : "no";
  function missionRows(res) {
    const m = (res.summary && res.summary.missions) || (res.scenario && res.scenario.missions);
    return Array.isArray(m) ? m : m && typeof m === "object" ? Object.entries(m).map(([k, v]) => Object.assign({ id: k }, v)) : [];
  }
  function renderPlanResult(res, st, x) {
    const s = res.summary || {}, c = casualties(res), pen = s.penetrations, missions = missionRows(res);
    const bad = missions.filter(m => m.feasible === false || m.centralCrossing || m.approachViable === false);
    const fair = isFair();
    const verdict = pen === undefined ? "Penetration not reported." : pen > 0 ? `Penetration: ${fmt(pen)} warhead${pen === 1 ? "" : "s"} reached the fleet.` : (isFair() ? "No warhead reached the objective." : "Defense held: no warhead reached the fleet.");
    const objLost = fair && (typeof c.fleet === "number" ? c.fleet : s.fleetLosses);
    const headline = fair
      ? (typeof objLost !== "number" ? "Objective status not reported." : objLost > 0 ? `Objective LOST (${fmt(objLost)} objective ship${objLost === 1 ? "" : "s"} destroyed).` : "Objective SURVIVED.")
      : null;
    pd.planOutcome.innerHTML = `<div class="brief"><h3>Result</h3>${headline ? `<p><b>${esc(headline)}</b> <span class="muted">${esc(verdict)} Laser damage is counted in losses, not penetrations.</span></p>` : `<p><b>${esc(verdict)}</b></p>`}` +
      (fair ? `<p>Interceptions (enemy warheads neutralized) ${fmt(s.interceptions != null ? s.interceptions : s.neutralizedMissiles)} · blasts reaching objective ${fmt(s.objectiveBlastHits)} · direct objective impacts ${fmt(s.objectiveImpacts)} · detonations ${fmt(s.detonations)} (${fmt(s.proximityDetonations)} proximity) · armed attackers still alive without impact by the end of the run (navigation/acquisition miss within the horizon, not a proven permanent miss) ${fmt(s.navigationMisses)} · central-body crashes ${fmt(s.centralWarheadCrashes)} · reserve launches ${fmt(s.payloadLaunches)}.</p><p class="muted">One seed, not a statistic. Per-craft outcomes are in Advanced.</p>` : "") +
      (fair ? "" : `<p>Interception by laser ${fmt(s.laserNeutralizations != null ? s.laserNeutralizations : s.neutralizedMissiles)}` +
      `${s.courseMiss != null ? " · missed on own course (navigation) " + fmt(s.courseMiss) : ""}${s.centralCrashes != null ? " · central-body crashes " + fmt(s.centralCrashes) : ""}${s.selfMisses != null ? " · self-misses " + compact(s.selfMisses, 80) : ""}.</p>`) +
      `<p>Fleet (objective) ships lost ${fmt(c.fleet)}${c.derived ? " (derived)" : ""} · picket ships lost ${fmt(c.picket)}${c.derived ? " (derived)" : ""} · laser shots ${fmt(s.shots)}.</p></div>` +
      (!fair && bad.length ? `<div class="notice bad">Invalid attack warning: ${bad.length} of ${missions.length} mission(s) infeasible, crossing the central body or not approach-viable. Their outcomes are not valid defensive tests.</div>` : "");

    let adv = "";
    const led = ledgerOf(x.built && x.built.config, res);
    if (led) adv += `<details><summary>Raw backend ledger</summary><pre style="white-space:pre-wrap">${esc(JSON.stringify(led, null, 1).slice(0, 6000))}</pre></details>`;
    if (fair) adv += `<details><summary>Fair-run metrics</summary><pre style="white-space:pre-wrap">${esc(JSON.stringify({ teamMetrics: s.teamMetrics, bodyOutcomes: s.bodyOutcomes, payloadOutcomes: s.payloadOutcomes }, null, 1).slice(0, 5000))}</pre></details>`;
    if (!fair && missions.length) adv += `<details><summary>Attack mission validity (${missions.length})</summary><table>${missions.slice(0, 30).map(m => `<tr><td>${esc(m.id || m.bodyId || m.vehicleId || "")}</td><td>${esc(compact(Object.fromEntries(Object.entries(m).filter(([k]) => k !== "id" && k !== "bodyId" && k !== "vehicleId")), 260))}</td></tr>`).join("")}</table></details>`;
    if (s.noDefenseValidity !== undefined) adv += `<p class="muted">Planned no-defense validity: ${esc(compact(s.noDefenseValidity, 400))}</p>`;
    if (x.control) {
      const cs = x.control.summary || {}, cm = missionRows(x.control);
      adv += `<div class="notice"><b>No-defense control</b>: penetrations ${fmt(cs.penetrations)}, objective blast ${yn(cs.actualMissionImpact !== undefined ? !!cs.actualMissionImpact : undefined)}, fleet lost ${fmt(casualties(x.control).fleet)}. ${(fair ? cs.objectiveBlastHits > 0 : cs.penetrations > 0) ? "This plan reaches the fleet undefended." : "<b>This plan did not reach the fleet even undefended</b>" + (fair ? " (a missed acquisition or course is a genuine attack failure, not a defense success)." : "; a defender 'win' is not meaningful.")} ${fair ? "No-defense disables friendly weapons and weapon launches only; sensing, shields, deception and maneuvers persist. " : ""}A control only tests this one plan; coarse-prior attacks are not assumed to hit.${cm.length ? " " + esc(compact(cm.map(m => ({ id: m.bodyId || m.id, noDefenseImpact: m.noDefenseImpact, feasible: m.feasible })), 300)) : ""}</div>`;
    } else if (x.controlErr) adv += `<div class="notice bad">No-defense control failed: ${esc(x.controlErr)}</div>`;
    pd.planAdvOut.innerHTML = adv;

    const cfg = res.scenario || {}, wk = Object.keys(cfg).filter(k => /weight|policy|priority/i.test(k));
    let pv = `<p>Policy in effect: <b>${esc(cfg.priority != null ? cfg.priority : st.policy)}</b> (staged ${esc(st.policy)}; seed ${fmt(st.seed, 0)}).</p>`;
    if (wk.length) pv += `<table>${wk.map(k => `<tr><th>${esc(k)}</th><td>${esc(compact(cfg[k], 300))}</td></tr>`).join("")}</table>`;
    const ca = s.contactAllocations;
    if (ca !== undefined) pv += `<details><summary>Contact allocations (${Array.isArray(ca) ? ca.length + " records" : "object"})</summary><pre style="white-space:pre-wrap">${esc(JSON.stringify(Array.isArray(ca) ? ca.slice(0, 20) : ca, null, 1).slice(0, 5000))}</pre></details>`;
    else pv += `<p class="muted">Backend reported no summary.contactAllocations.</p>`;
    pv += `<p class="muted">Per-shot eligible contact IDs, probabilities and in-flight shot evidence IDs are in the "fire" events in the timeline ("Show fire decisions").</p>`;
    pd.planPolicyView.innerHTML = pv;
  }
  function clearPlanResult() { for (const id of ["planOutcome", "planAdvOut", "planPolicyView"]) pd[id].innerHTML = ""; }

  async function sweep(kind) {
    if (state.running) return;
    const st = stagedPlan();
    try { validatePlan(st); } catch (e) { showPlanErr(e.message || String(e)); return; }
    showPlanErr("");
    const combos = kind === "budget" ? RATIOS.map(r => [r, st.policy]) : planCat.policies.map(p => [st.ratio, p]);
    const token = ++state.token;
    const ctrl = typeof AbortController === "function" ? new AbortController() : { signal: undefined, abort() {} };
    state.ctrl = ctrl;
    setBusy(true, `Sweep 0/${combos.length}…`);
    const rows = [];
    try {
      for (let i = 0; i < combos.length; i++) {
        const [r, p] = combos[i];
        let row;
        try {
          const b = buildPlan(st, r, isFair() ? undefined : p);
          const res = await CM.runScenarioAsync(b.config, { signal: ctrl.signal, yieldMs: 8, guidanceController: isFair() ? window.FairCombat.commandFor : undefined, onProgress: f => { if (token === state.token) dom.progress.value = (i + f) / combos.length; } });
          if (token !== state.token) return;
          const led = ledgerOf(b.config, res), c = casualties(res), s = res.summary || {};
          row = { r, p, budget: b.budget, spent: led && led.attacker && led.attacker.spentPoints, unspent: led && led.attacker && led.attacker.unspentPoints,
            veh: led && led.attacker && led.attacker.vehicleCount, capped: led && led.attacker && led.attacker.capped, pen: s.penetrations, neu: s.neutralizedMissiles, fleet: c.fleet, picket: c.picket };
        } catch (e) { if (e && e.name === "AbortError") throw e; row = { r, p, err: e.message || String(e) }; }
        rows.push(row);
        dom.runState.textContent = `Sweep ${i + 1}/${combos.length}…`;
      }
    } catch (e) {
      if (token === state.token) setBusy(false, e && e.name === "AbortError" ? "Sweep cancelled." : "Sweep failed.");
      if (!(e && e.name === "AbortError")) showPlanErr(e.message || String(e));
      return;
    }
    if (token !== state.token) return;
    setBusy(false, `Sweep done: ${rows.length} runs (displayed run unchanged).`);
    pd.planSweep.innerHTML = `<h2>${kind === "budget" ? "Budget" : "Policy"} sweep <span class="muted">(${esc(st.defense)} vs ${esc(st.attack)}, seed ${fmt(st.seed, 0)})</span></h2><table><tr><th>ratio</th><th>policy</th><th>budget</th><th>spent</th><th>unspent</th><th>vehicles</th><th>penetrations</th><th>neutralized</th><th>fleet lost</th><th>picket lost</th></tr>` +
      rows.map(o => o.err ? `<tr><td>${fmt(o.r)}</td><td>${esc(o.p)}</td><td colspan="8" class="dev">${esc(o.err)}</td></tr>` :
        `<tr><td>${fmt(o.r)}</td><td>${esc(o.p)}</td><td>${fmt(o.budget)}</td><td>${fmt(o.spent)}</td><td>${fmt(o.unspent)}</td><td>${fmt(o.veh)}${o.capped ? " (capped)" : ""}</td><td>${fmt(o.pen)}</td><td>${fmt(o.neu)}</td><td>${fmt(o.fleet)}</td><td>${fmt(o.picket)}</td></tr>`).join("") +
      `</table><p class="muted">One seed per row: single-seed outcomes are anecdotes, not statistics. Use the evaluator CLI for the full matrix.</p>`;
  }

  // ---------- init ----------
  function init() {
    if (!CM || typeof CM.createScenario !== "function" || typeof CM.runScenarioAsync !== "function") throw new Error("combat-model.js did not provide CombatModel.createScenario/runScenarioAsync.");
    dom.preset.innerHTML = (CM.PRESETS || []).map(p => `<option value="${esc(p.id)}">${esc(p.name || p.id)}</option>`).join("");
    dom.preset.addEventListener("change", () => { loadPreset(dom.preset.value); });
    dom.run.addEventListener("click", run);
    dom.cancel.addEventListener("click", cancel);
    dom.play.addEventListener("click", togglePlay);
    dom.scrub.addEventListener("input", () => { state.playing = false; dom.play.textContent = "Play"; seek(parseInt(dom.scrub.value, 10) || 0); });
    for (const id of ["showTruth", "showContacts", "showCones", "showFuture"]) dom[id].addEventListener("change", () => { draw(); renderState(); if (id === "showTruth" && state.result) { renderEvents(); renderReports(); } });
    dom.fit.addEventListener("click", () => { fitView(); draw(); });
    dom.evFilter.addEventListener("change", () => { evPage = 0; if (state.result) renderEvents(); });
    dom.evPrev.addEventListener("click", () => { dom.evFollow.checked = false; evPage--; renderEvents(); });
    dom.evNext.addEventListener("click", () => { dom.evFollow.checked = false; evPage++; renderEvents(); });
    dom.evFollow.addEventListener("change", () => { if (state.result) markEvents(); });
    dom.evBody.addEventListener("click", ev => {
      let n = ev.target;
      while (n && n.dataset === undefined) n = n.parentNode;
      while (n && !(n.dataset && n.dataset.i !== undefined)) n = n.parentNode;
      if (n && pageRows[+n.dataset.i]) { state.playing = false; dom.play.textContent = "Play"; seekTime(evT(pageRows[+n.dataset.i])); }
    });
    dom.reset.addEventListener("click", () => {
      const seed = state.values.seed;
      state.values = Object.assign({}, state.defaults);
      if (seed !== undefined) state.values.seed = seed;
      renderParams(); updateDirty();
    });
    dom.save.addEventListener("click", () => {
      const name = dom.saveName.value.trim();
      if (!name) return;
      const o = loadSaved();
      o[name] = { presetId: state.presetId, overrides: overrides() };
      if (storeSaved(o)) { renderSaved(); dom.saved.value = name; }
    });
    dom.load.addEventListener("click", () => {
      const s = loadSaved()[dom.saved.value];
      if (!s || !(CM.PRESETS || []).some(p => p.id === s.presetId)) return;
      dom.preset.value = s.presetId;
      loadPreset(s.presetId);
      for (const k of Object.keys(s.overrides || {})) if (k in state.values) state.values[k] = s.overrides[k];
      renderParams(); updateDirty();
    });
    dom.del.addEventListener("click", () => {
      const o = loadSaved();
      delete o[dom.saved.value];
      storeSaved(o); renderSaved();
    });
    let drag = null;
    dom.plot.addEventListener("pointerdown", e => { drag = { x: e.clientX, y: e.clientY, cx: state.view.cx, cy: state.view.cy, moved: false }; dom.plot.setPointerCapture && dom.plot.setPointerCapture(e.pointerId); });
    dom.plot.addEventListener("pointermove", e => {
      if (!drag) return;
      const r = dom.plot.getBoundingClientRect(), k = dom.plot.width / (r.width || dom.plot.width);
      const dx = (e.clientX - drag.x) * k, dy = (e.clientY - drag.y) * k;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      state.view.cx = drag.cx - dx / state.view.scale;
      state.view.cy = drag.cy + dy / state.view.scale;
      draw();
    });
    dom.plot.addEventListener("pointerup", e => {
      if (drag && !drag.moved && state.result) pick(e);
      drag = null;
    });
    dom.plot.addEventListener("wheel", e => {
      if (e.preventDefault) e.preventDefault();
      state.view.scale *= e.deltaY < 0 ? 1.15 : 1 / 1.15;
      draw();
    }, { passive: false });
    dom.legend.textContent = "Cone lengths are illustrative, not detection or deception range. Blue own ships · orange enemy ships (truth only) · yellow triangles missiles · violet squares decoys · dashed circles estimated contacts (1σ) · red segments laser pulses (short shots linger briefly) · orange rings blasts · cyan arcs shields. Sensor wedges: dashed teal = wide scout; solid yellow = tracking targeter. Dotted violet sector = deceiver observer coverage; its dotted link identifies the allied vessel whose signal is modified, not a beam path. Developer truth: hollow triangle = warhead disabled; 'drive disabled; drifting' = still dangerous but unable to steer. Surface-absorbed wrecks stop at the planet.";
    dom.notes.innerHTML = `<div class="notice">Estimated view shows only your assets and the defender's tracks. Enable developer truth to study what the sensors cannot know. Defence logic never reads truth.</div>`;
    initPlanUi();
    renderSaved();
    const first = (CM.PRESETS || [])[0];
    if (!first) throw new Error("CombatModel.PRESETS is empty.");
    dom.preset.value = first.id;
    loadPreset(first.id);
    setMode("fair");
  }

  function pick(e) {
    const r = dom.plot.getBoundingClientRect(), k = dom.plot.width / (r.width || dom.plot.width);
    const mx = (e.clientX - r.left) * k, my = (e.clientY - r.top) * k;
    let best = null, bd = 20 * 20;
    for (const b of state.result.frames[state.idx].bodies || []) {
      if (!bFriendly(b) && !dom.showTruth.checked) continue;
      const p = bPos(b), d = (sx(p[0]) - mx) ** 2 + (sy(p[1]) - my) ** 2;
      if (d < bd) { bd = d; best = b.id; }
    }
    state.selected = best;
    draw();
  }

  try { init(); } catch (e) { fatal(e); }
})();
