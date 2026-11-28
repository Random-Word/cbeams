(function () {
  "use strict";

  const M = window.SensorModel;
  const BOUNDS = { minX: -240, maxX: 240, minY: -180, maxY: 180 };
  const COLUMNS = 96;
  const ROWS = 72;
  const K_MAX = 142;
  const RANGE_MAX = 500;
  const COLORS = { A: "#7fb7ff", B: "#ffb86b", C: "#d4a2ff" };
  const HEAT_MIN = 1e-4;
  const PLAY_STEPS_PER_SECOND = 6;

  const $ = id => {
    const element = document.getElementById(id);
    if (!element) throw new Error(`Missing DOM element #${id}`);
    return element;
  };
  const dom = {};
  for (const id of ["plot", "legend", "timeline", "status", "K", "T", "Kout", "Tout", "linked", "play",
    "sensors", "sigma", "rebuild", "buildInfo", "rangeOn", "refSensor", "rangeCenter", "rangeCenterOut",
    "rangeHalf", "rangeInfo", "showRays", "showMean", "showTruth", "diag", "inspector", "fatal", "mode", "modeNote", "extScenario",
    "extAnalyst", "extWarn", "baseNote", "timelineNote"]) dom[id] = $(id);

  const HAS_EXT = ["createExtendedScenario", "simulateExposures", "buildExtendedCache", "inferExtended"].every(n => typeof M[n] === "function");
  // Declared estimates are fixtures with fixed coordinates: they are what the controlling unit believes, not true positions.
  const SOURCE_CONTACTS = [
    { id: "E1", x: -105, y: -40, label: "E1 early estimate of the source" },
    { id: "E2", x: 40, y: 50, label: "E2 stale/wrong estimate" },
  ];
  const SENSOR_CONTACTS = [
    { id: "kA", x: -165, y: -95, label: "A' estimate of sensor A" },
    { id: "kB", x: 155, y: -85, label: "B' estimate of sensor B" },
    { id: "kC", x: 15, y: 135, label: "C' estimate of sensor C" },
  ];
  const defaultDeceiver = () => ({ mode: "none", aim: "fixed", headingDeg: 200, widthDeg: 40, power: 180000, attenuation: 0.15,
    biasDeg: 14, start: 30, end: 90 });
  const towardSourceDeg = s => Math.round(Math.atan2(M.DEFAULT_SOURCE.y - s.y, M.DEFAULT_SOURCE.x - s.x) * 180 / Math.PI);

  const state = {
    mode: HAS_EXT ? "extended" : "baseline",
    scn: {
      illumination: 2e9,
      source: { brightness: 180000, reflectivity: 1 },
      sensors: M.DEFAULT_SENSORS.map(s => ({ id: s.id, mode: "passive", aim: "fixed", headingDeg: towardSourceDeg(s), widthDeg: 90 })),
      deceiver: defaultDeceiver(),
    },
    analyst: { mode: "honest", brightness: 180000, reflectivity: 1, lifetime: 120, deceiver: Object.assign(defaultDeceiver(), { mode: "conceal" }) },
    sim: null,
    sensors: M.DEFAULT_SENSORS.map(s => ({ id: s.id, x: s.x, y: s.y, delay: s.delay, included: true })),
    sigmaDraft: M.DEFAULTS.noiseDegrees,
    K: 64,
    T: 64,
    linked: true,
    playing: false,
    range: { on: false, ref: "A", center: 150, half: 50 },
    showRays: false,
    showMean: false,
    showTruth: false,
    bank: M.createBank(M.DEFAULTS.maxSpeed),
    cache: null,
    built: null,
    building: false,
    buildToken: 0,
    posterior: null,
    posteriorKey: "",
    inferCount: 0,
  };

  const heatCanvas = document.createElement("canvas");
  heatCanvas.width = COLUMNS;
  heatCanvas.height = ROWS;

  function showFatal(error) {
    const message = error && error.stack ? error.stack : String(error);
    dom.fatal.textContent = "Error (not recovered): " + message;
    dom.fatal.style.display = "block";
  }
  window.addEventListener("error", event => showFatal(event.error || event.message));
  window.addEventListener("unhandledrejection", event => showFatal(event.reason));

  const fmt = (value, digits = 1) => Number(value).toFixed(digits);
  const interval = (values, digits = 1) => values.map(v => fmt(v, digits)).join(", ");
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  // ---------- experiment build ----------
  function currentSensorsForModel() {
    return state.sensors.map(s => ({ id: s.id, x: s.x, y: s.y, delay: s.delay }));
  }

  const ext = () => state.mode === "extended";
  const contactById = (list, id) => list.find(c => c.id === id) || null;

  function sensorAim(sc, sensor) {
    const contact = sc.aim === "fixed" ? null : contactById(SOURCE_CONTACTS, sc.aim);
    const headingDeg = contact ? Math.atan2(contact.y - sensor.y, contact.x - sensor.x) * 180 / Math.PI : sc.headingDeg;
    return { contact, headingDeg };
  }

  function scenarioInput() {
    const noiseDegrees = state.sigmaDraft;
    const sensors = state.sensors.map(s => {
      const sc = state.scn.sensors.find(q => q.id === s.id);
      const aim = sensorAim(sc, s);
      return { id: s.id, x: s.x, y: s.y, delay: s.delay, mode: sc.mode, widthDeg: sc.widthDeg, intrinsicWidthDeg: 2 * noiseDegrees,
        orientation: sc.aim === "fixed" ? "fixed" : "track", headingDeg: aim.headingDeg,
        trackContact: aim.contact ? { id: aim.contact.id, x: aim.contact.x, y: aim.contact.y } : null };
    });
    const d = state.scn.deceiver;
    const contact = d.aim === "fixed" ? null : contactById(SENSOR_CONTACTS, d.aim);
    return { noiseDegrees, sensors, illuminationPower: state.scn.illumination,
      source: Object.assign({}, M.DEFAULT_SOURCE, state.scn.source),
      deceiver: Object.assign({}, d, { orientation: contact ? "track" : "fixed",
        trackContact: contact ? { id: contact.id, x: contact.x, y: contact.y } : null }) };
  }

  function analystInput() {
    const a = state.analyst;
    const d = a.deceiver;
    const contact = d.aim === "fixed" ? null : contactById(SENSOR_CONTACTS, d.aim);
    return { mode: a.mode, brightness: a.brightness, reflectivity: a.reflectivity, sourceStart: 0, sourceEnd: a.lifetime,
      deceiver: a.mode === "assume" && d.mode !== "none" ? Object.assign({}, d, { orientation: contact ? "track" : "fixed",
        trackContact: contact ? { id: contact.id, x: contact.x, y: contact.y } : null }) : null };
  }

  // Signature of everything that determines the generated measurements (a new experiment) or the analyst factors.
  function scenarioSig() {
    if (!ext()) {
      return JSON.stringify([state.mode, state.sigmaDraft, state.sensors.map(s => [s.x, s.y])]);
    }
    const input = scenarioInput();
    return JSON.stringify([state.mode, input]);
  }
  const analystSig = () => (ext() ? JSON.stringify(analystInput()) : "");

  function isPending() {
    return !state.built || state.built.sig !== scenarioSig() || state.built.asig !== analystSig();
  }

  function requestRebuild() {
    const sigma = Number(dom.sigma.value);
    if (!(sigma > 0) || !Number.isFinite(sigma)) {
      showFatal(new Error("Noise sigma must be a positive number of degrees."));
      return;
    }
    state.sigmaDraft = sigma;
    state.building = true;
    state.posterior = null;
    state.posteriorKey = "";
    const token = ++state.buildToken;
    scheduleRender();
    if (state.abort) state.abort.abort();
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    state.abort = controller;
    state.progress = 0;
    const tokenNow = token;
    // Two frames so the busy message paints before the first compute chunk runs.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (tokenNow !== state.buildToken) return;
      runBuild(tokenNow, controller).catch(error => {
        if (error && error.name === "AbortError") return;
        if (tokenNow === state.buildToken) state.building = false;
        showFatal(error);
        scheduleRender();
      });
    }));
  }

  async function runBuild(token, controller) {
    const stale = () => token !== state.buildToken;
    const sigma = state.sigmaDraft;
    const sig = scenarioSig();
    const asig = analystSig();
    const start = performance.now();
    let built;
    let cache;
    let sim = state.sim;
    let scenario = state.scenario;
    if (!ext()) {
      const config = Object.assign({}, M.DEFAULTS, { noiseDegrees: sigma });
      const sensors = currentSensorsForModel();
      const observations = M.generateObservations(M.DEFAULT_SOURCE, sensors, config);
      cache = M.buildCache(state.bank, observations, config);
      sim = null;
      built = { sig, asig, sensors, noise: sigma, observations: observations.length, kind: "cold" };
    } else {
      // Analyst-only change: keep the simulated exposures and hand the previous cache back for geometry reuse.
      const warm = !!(state.built && state.built.sig === sig && sim && state.cache);
      if (!warm) {
        scenario = M.createExtendedScenario(scenarioInput());
        sim = M.simulateExposures(scenario);
      }
      const previous = warm ? state.cache : undefined;
      if (typeof M.buildExtendedCacheAsync === "function") {
        cache = await M.buildExtendedCacheAsync(state.bank, sim.exposures, analystInput(), {
          previousCache: previous || null, signal: controller ? controller.signal : undefined, timeBudgetMs: 8, chunkSize: 128,
        });
      } else {
        cache = M.buildExtendedCache(state.bank, sim.exposures, analystInput(), previous);
      }
      built = { sig, asig, noise: sigma, observations: sim.exposures.length, kind: warm ? "warm" : "cold" };
    }
    // An obsolete generation never publishes.
    if (stale()) return;
    built.ms = performance.now() - start;
    state.scenario = scenario;
    state.sim = sim;
    state.cache = cache;
    state.built = built;
    state.building = false;
    state.abort = null;
    state.posterior = null;
    state.posteriorKey = "";
    scheduleRender();
  }

  // ---------- range hypothesis ----------
  function rangeStatus() {
    const r = state.range;
    if (!r.on) return { kind: "off" };
    const sensor = state.sensors.find(s => s.id === r.ref);
    if (!sensor.included) return { kind: "noref", message: `Reference sensor ${r.ref} is not included. Range assumption is not applied and no posterior is shown.` };
    const stream = state.cache && state.cache.streams.get(r.ref);
    const prefix = stream ? M.latestPrefix(stream, state.K) : null;
    if (!prefix) return { kind: "nodelivery", message: `No observation from ${r.ref} delivered by K=${state.K}. Range assumption is not applied and no posterior is shown.` };
    const ts = prefix.observation.receivedAt;
    const limit = M.DEFAULTS.c * ts;
    const min = Math.max(0, r.center - r.half);
    const max = r.center + r.half;
    if (min > limit) {
      return { kind: "impossible", ts, limit, min, max, message: `Lower bound ${fmt(min)} exceeds c\u00b7t_s = ${fmt(limit)}: the source was born at t=0, so range cannot exceed this. Not applied; no posterior is shown.` };
    }
    return { kind: "ok", ts, limit, min, max };
  }

  // ---------- inference (recomputed only when K, sensors, range, or cache change) ----------
  function getPosterior() {
    if (!state.cache || state.building || isPending()) return null;
    const range = rangeStatus();
    if (range.kind === "noref" || range.kind === "nodelivery" || range.kind === "impossible") {
      return { blocked: range.message, range };
    }
    const ids = state.sensors.filter(s => s.included && state.cache.streams.has(s.id)).map(s => s.id);
    const assumption = range.kind === "ok" ? { sensorId: state.range.ref, min: range.min, max: range.max } : null;
    const key = [ids.join(""), state.K, assumption ? `${assumption.sensorId}:${assumption.min}:${assumption.max}` : "-", state.built.sig, state.built.asig].join("|");
    if (state.posterior && state.posteriorKey === key) return state.posterior;
    const result = ext() ? M.inferExtended(state.cache, ids, state.K, assumption) : M.infer(state.cache, ids, state.K, assumption);
    state.inferCount++;
    const summaries = new Map();
    if (!result.error && !ext()) for (const id of ids) summaries.set(id, M.observationSummary(state.cache, result, id));
    state.posterior = { result, summaries, ids, range };
    state.posteriorKey = key;
    return state.posterior;
  }

  // ---------- render ----------
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      render();
    });
  }

  const ramp = [[0, [12, 40, 52]], [0.35, [30, 110, 118]], [0.65, [90, 200, 160]], [0.85, [230, 240, 150]], [1, [255, 255, 255]]];
  function heatColor(t) {
    for (let i = 1; i < ramp.length; i++) {
      if (t <= ramp[i][0]) {
        const [t0, c0] = ramp[i - 1];
        const [t1, c1] = ramp[i];
        const f = (t - t0) / (t1 - t0);
        return c0.map((v, k) => Math.round(v + (c1[k] - v) * f));
      }
    }
    return ramp[ramp.length - 1][1];
  }

  function massToUnit(mass) {
    return clamp(Math.log10(mass / HEAT_MIN) / -Math.log10(HEAT_MIN), 0, 1);
  }

  function drawLegend() {
    const ctx = dom.legend.getContext("2d");
    for (let x = 0; x < 260; x++) {
      const [r, g, b] = heatColor(x / 259);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x, 0, 1, 14);
    }
  }

  const toX = (x, w) => (x - BOUNDS.minX) / (BOUNDS.maxX - BOUNDS.minX) * w;
  const toY = (y, h) => (BOUNDS.maxY - y) / (BOUNDS.maxY - BOUNDS.minY) * h;

  const DEG = Math.PI / 180;
  const exposuresOf = id => (state.sim ? state.sim.exposures.filter(e => e.sensorId === id) : []);
  function latestExposure(id, detectionOnly) {
    let best = null;
    for (const e of exposuresOf(id)) {
      if (e.availableAt > state.K || (detectionOnly && !e.registeredReturn)) continue;
      if (!best || e.availableAt > best.availableAt) best = e;
    }
    return best;
  }

  function drawWedge(ctx, w, h, x, y, heading, width, radius, color, dashed) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    if (width >= 2 * Math.PI - 1e-6) {
      ctx.globalAlpha = 0.5;
      ctx.setLineDash([2, 5]);
      ctx.beginPath(); ctx.arc(toX(x, w), toY(y, h), radius * w / 480 * 0.5, 0, 2 * Math.PI); ctx.stroke();
      ctx.restore();
      return;
    }
    const pts = [[toX(x, w), toY(y, h)]];
    const n = 24;
    for (let i = 0; i <= n; i++) {
      const a = heading - width / 2 + width * i / n;
      pts.push([toX(x + Math.cos(a) * radius, w), toY(y + Math.sin(a) * radius, h)]);
    }
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.closePath();
    ctx.globalAlpha = 0.1;
    ctx.fill();
    ctx.globalAlpha = 0.8;
    ctx.setLineDash(dashed ? [8, 4] : []);
    ctx.stroke();
    ctx.restore();
  }

  function drawExtOverlays(ctx, w, h) {
    ctx.font = "15px system-ui, sans-serif";
    for (const s of state.sensors) {
      if (!s.included) continue;
      const e = latestExposure(s.id, false);
      if (!e) continue;
      drawWedge(ctx, w, h, s.x, s.y, e.headingRad, e.widthRad, 170, COLORS[s.id], e.mode === "active");
    }
    const used = new Set(state.scn.sensors.map(sc => sc.aim).filter(a => a !== "fixed"));
    if (state.showTruth) used.add(state.scn.deceiver.aim);
    for (const c of SOURCE_CONTACTS.concat(SENSOR_CONTACTS)) {
      if (!used.has(c.id)) continue;
      const px = toX(c.x, w);
      const py = toY(c.y, h);
      ctx.strokeStyle = "#cfd8dc";
      ctx.beginPath(); ctx.moveTo(px, py - 7); ctx.lineTo(px + 7, py); ctx.lineTo(px, py + 7); ctx.lineTo(px - 7, py); ctx.closePath(); ctx.stroke();
      ctx.fillStyle = "#cfd8dc";
      ctx.fillText(c.id + " (declared estimate)", px + 10, py + 5);
    }
  }

  function drawDeceiverTruth(ctx, w, h) {
    const d = state.scn.deceiver;
    if (d.mode === "none") return;
    const src = M.DEFAULT_SOURCE;
    const ox = src.x + src.vx * state.T;
    const oy = src.y + src.vy * state.T;
    const contact = d.aim === "fixed" ? null : contactById(SENSOR_CONTACTS, d.aim);
    const heading = contact ? Math.atan2(contact.y - oy, contact.x - ox) : d.headingDeg * DEG;
    drawWedge(ctx, w, h, ox, oy, heading, d.widthDeg * DEG, 260, "#ff6b6b", true);
    ctx.fillStyle = "#ff6b6b";
    ctx.fillText(`deceiver ${d.mode} cone (developer truth)`, toX(ox, w) + 10, toY(oy, h) + 24);
  }

  function detectionRays(post) {
    if (!ext()) return post.result.prefixes.map(p => p.observation);
    const rays = [];
    for (const s of state.sensors) {
      if (!s.included) continue;
      const e = latestExposure(s.id, true);
      if (e) rays.push({ sensorId: s.id, sensorX: e.sensorX, sensorY: e.sensorY, bearing: e.registeredReturn.bearing, receivedAt: e.receivedAt });
    }
    return rays;
  }

  function drawPlot(post) {
    const canvas = dom.plot;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#060c10";
    ctx.fillRect(0, 0, w, h);

    let projection = null;
    if (post && !post.blocked && !post.result.error) {
      projection = M.project(state.bank, post.result.weights, state.T, BOUNDS, COLUMNS, ROWS);
      const hctx = heatCanvas.getContext("2d");
      const image = hctx.createImageData(COLUMNS, ROWS);
      for (let i = 0; i < projection.cells.length; i++) {
        const mass = projection.cells[i];
        if (mass < HEAT_MIN) continue;
        const [r, g, b] = heatColor(massToUnit(mass));
        image.data[i * 4] = r;
        image.data[i * 4 + 1] = g;
        image.data[i * 4 + 2] = b;
        image.data[i * 4 + 3] = 255;
      }
      hctx.putImageData(image, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(heatCanvas, 0, 0, w, h);
    }

    ctx.lineWidth = 1;
    ctx.font = "16px system-ui, sans-serif";
    ctx.fillStyle = "#6f8a92";
    ctx.strokeStyle = "rgba(148,173,180,0.16)";
    for (let x = -240; x <= 240; x += 60) {
      ctx.beginPath(); ctx.moveTo(toX(x, w) + 0.5, 0); ctx.lineTo(toX(x, w) + 0.5, h); ctx.stroke();
      if (x > -240 && x < 240) ctx.fillText(String(x), toX(x, w) + 4, h - 6);
    }
    for (let y = -180; y <= 180; y += 60) {
      ctx.beginPath(); ctx.moveTo(0, toY(y, h) + 0.5); ctx.lineTo(w, toY(y, h) + 0.5); ctx.stroke();
      if (y > -180 && y < 180) ctx.fillText(String(y), 6, toY(y, h) - 4);
    }

    if (ext() && state.sim && !isPending()) drawExtOverlays(ctx, w, h);
    if (ext() && state.showTruth) drawDeceiverTruth(ctx, w, h);

    if (state.showTruth) {
      const s = M.DEFAULT_SOURCE;
      ctx.strokeStyle = "#ff6b6b";
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(toX(s.x, w), toY(s.y, h));
      ctx.lineTo(toX(s.x + s.vx * K_MAX, w), toY(s.y + s.vy * K_MAX, h));
      ctx.stroke();
      ctx.setLineDash([]);
      const px = toX(s.x + s.vx * state.T, w);
      const py = toY(s.y + s.vy * state.T, h);
      ctx.beginPath(); ctx.arc(px, py, 7, 0, 2 * Math.PI); ctx.stroke();
      ctx.fillStyle = "#ff6b6b";
      ctx.fillText("true (developer)", px + 10, py - 8);
    }

    if (state.showRays && post && !post.blocked) {
      for (const o of detectionRays(post)) {
        const dist = 600;
        ctx.strokeStyle = COLORS[o.sensorId];
        ctx.fillStyle = COLORS[o.sensorId];
        ctx.globalAlpha = 0.75;
        ctx.setLineDash([3, 6]);
        ctx.beginPath();
        ctx.moveTo(toX(o.sensorX, w), toY(o.sensorY, h));
        ctx.lineTo(toX(o.sensorX + Math.cos(o.bearing) * dist, w), toY(o.sensorY + Math.sin(o.bearing) * dist, h));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        const lx = toX(o.sensorX, w) + Math.cos(o.bearing) * 70;
        const ly = toY(o.sensorY, h) - Math.sin(o.bearing) * 70;
        ctx.fillText(`${o.sensorId} ${ext() ? "apparent " : ""}ray, emitted before t_s=${fmt(o.receivedAt, 0)}`, clamp(lx, 4, w - 230), clamp(ly, 16, h - 24));
      }
    }

    if (state.showMean && projection) {
      const px = toX(projection.meanX, w);
      const py = toY(projection.meanY, h);
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px - 8, py - 8); ctx.lineTo(px + 8, py + 8);
      ctx.moveTo(px - 8, py + 8); ctx.lineTo(px + 8, py - 8);
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.fillStyle = "#fff";
      ctx.fillText("weighted mean (hedge; may differ from strongest mode)", px + 12, py + 18);
    }

    for (const s of state.sensors) {
      const px = toX(s.x, w);
      const py = toY(s.y, h);
      ctx.strokeStyle = COLORS[s.id];
      ctx.fillStyle = s.included ? COLORS[s.id] : "#060c10";
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(px, py, 9, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
      ctx.lineWidth = 1;
      ctx.fillStyle = COLORS[s.id];
      ctx.fillText(s.id + (s.included ? "" : " (off)"), px + 13, py - 11);
    }

    if (isPending() || state.building) {
      ctx.fillStyle = "rgba(6,12,16,0.8)";
      ctx.fillRect(0, h / 2 - 28, w, 56);
      ctx.fillStyle = "#80dcce";
      ctx.font = "22px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(state.building ? (ext() ? "Rebuilding (page stays responsive)\u2026" : "Rebuilding measurements and likelihood cache\u2026") : "Staged edits not applied \u2013 results hidden", w / 2, h / 2 + 8);
      ctx.textAlign = "left";
    }
    return projection;
  }

  function drawTimeline() {
    const canvas = dom.timeline;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.font = "15px system-ui, sans-serif";
    const left = 40;
    const right = w - 16;
    const x = t => left + t / K_MAX * (right - left);
    ctx.strokeStyle = "rgba(148,173,180,0.3)";
    ctx.fillStyle = "#6f8a92";
    for (let t = 0; t <= 140; t += 20) {
      ctx.beginPath(); ctx.moveTo(x(t), 8); ctx.lineTo(x(t), h - 22); ctx.stroke();
      ctx.fillText(String(t), x(t) - 8, h - 6);
    }
    state.sensors.forEach((s, i) => {
      const y = 28 + i * 28;
      ctx.fillStyle = COLORS[s.id];
      ctx.globalAlpha = s.included ? 1 : 0.35;
      ctx.fillText(s.id, 14, y + 5);
      const stream = state.cache && state.cache.streams.get(s.id);
      if (ext() && state.sim && !isPending()) {
        for (const e of exposuresOf(s.id)) {
          const delivered = e.availableAt <= state.K;
          const detected = !!e.registeredReturn;
          ctx.strokeStyle = COLORS[s.id];
          ctx.fillStyle = delivered && detected ? COLORS[s.id] : "#060c10";
          ctx.globalAlpha = (s.included ? 1 : 0.35) * (delivered ? 1 : 0.4);
          ctx.beginPath(); ctx.arc(x(e.availableAt), y, detected ? 4.5 : 3, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
        }
        ctx.globalAlpha = s.included ? 1 : 0.35;
      } else if (stream && !isPending() && !ext()) {
        for (const p of stream) {
          const delivered = p.observation.availableAt <= state.K;
          ctx.strokeStyle = COLORS[s.id];
          ctx.fillStyle = delivered ? COLORS[s.id] : "#060c10";
          ctx.beginPath(); ctx.arc(x(p.observation.availableAt), y, 4, 0, 2 * Math.PI); ctx.fill(); ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;
    });
    ctx.strokeStyle = "#80dcce"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x(state.K), 6); ctx.lineTo(x(state.K), h - 22); ctx.stroke();
    ctx.fillStyle = "#80dcce"; ctx.fillText("K", x(state.K) + 4, 16);
    ctx.strokeStyle = "#e6e6e6"; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(x(state.T), 6); ctx.lineTo(x(state.T), h - 22); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#e6e6e6"; ctx.fillText("T", x(state.T) + 4, 30 + 3 * 28 - 10);
  }

  function notice(text, cls = "") {
    return `<div class="notice ${cls}">${text}</div>`;
  }

  function renderStatus(post, projection) {
    if (state.building) return notice("Building measurements and likelihood cache\u2026 results hidden until it finishes.", "busy");
    if (isPending()) return notice(ext() ? "Staged scenario or analyst edits are not applied yet; the previous results are hidden as stale. Use the Apply button in the changed panel." : "Sensor positions or noise changed: waiting to rebuild. Previous results are hidden.", "busy");
    if (!post) return "";
    if (post.blocked) return notice(post.blocked, "bad");
    const r = post.result;
    let html = "";
    if (r.error) return notice(`Empty branch: ${r.error}`, "bad");
    if (r.count === 0) {
      html += notice("Prior only: no included observation has been delivered by K. Mass is the uniform candidate bank, not a result.");
    }
    const outside = projection ? projection.outside : 0;
    html += `<p>Conditional on the model and its ${state.bank.count} uniform candidate states: ${fmt(100 * (1 - outside), 1)}% of mass is in view at T=${state.T}; ${fmt(100 * outside, 1)}% lies outside the viewport.</p>`;
    if (state.T !== state.K) html += `<p class="muted">${state.T < state.K ? "Smoothing" : "Prediction"}: K=${state.K}, T=${state.T}; same posterior, displayed at a different epoch.</p>`;
    return html;
  }

  function renderDiag(post) {
    if (!post || post.blocked) return post ? notice("No posterior (see status).", "bad") : "";
    const r = post.result;
    let html = `<table><tr><th>Observations used</th><td>${r.count}</td></tr>`;
    html += `<tr><th>Supported candidates</th><td>${r.supported} of ${state.bank.count}</td></tr>`;
    if (!r.error) {
      html += `<tr><th>Grid ESS</th><td>${fmt(r.ess, 1)} (finite-grid diagnostic, not confidence)</td></tr>`;
      if (r.bestRms !== null) html += `<tr><th>Best-candidate RMS</th><td>${fmt(r.bestRms, 2)} &sigma;</td></tr>`;
    }
    if (state.cache.saturated) html += `<tr><th>Cache</th><td>Float32 likelihood clipping occurred (saturated)</td></tr>`;
    if (ext() && state.sim) {
      let det = 0;
      let empty = 0;
      for (const e of state.sim.exposures) {
        if (e.availableAt > state.K || !state.sensors.find(q => q.id === e.sensorId).included) continue;
        if (e.registeredReturn) det++; else empty++;
      }
      html += `<tr><th>Delivered exposures used</th><td>${det} detections, ${empty} empty</td></tr>`;
      html += `<tr><th>Analyst model</th><td>${state.analyst.mode === "honest" ? "honest: no deceiver assumed" : "user-assumed deceiver: " + state.analyst.deceiver.mode}</td></tr>`;
    }
    html += `<tr><th>Inference runs</th><td>${state.inferCount}</td></tr></table>`;
    if (!r.error && r.ess < 30) html += notice("<strong>Finite-grid precision warning (ESS &lt; 30):</strong> the discrete candidate bank has collapsed onto very few trajectories. The plot shows that sparse bank mass as-is, not calibrated uncertainty or real coverage; expect gaps and blocky cells. Refinement of the grid is needed for precise mass.", "warn");
    if (r.bestRms !== null && r.bestRms > 5) html += notice("Best candidate misfits the bearings by more than 5\u03c3: the data are incompatible with this model (or the range assumption). The map is not meaningful.", "bad");
    if (ext() && state.analyst.mode === "honest" && state.scn.deceiver.mode !== "none") {
      html += notice("The scenario contains a deceiver but the analyst model assumes none. Nothing tells the analysis so; a misfit or confident wrong map is a consequence of that assumption.", "warn");
    }
    html += `<p class="muted">Heat is discrete trajectory-bank probability mass, not a calibrated continuous density. Quantile intervals in the inspector are weighted summaries and can span distinct modes.</p>`;
    return html;
  }

  function renderExposureInspector() {
    const rows = state.sim.exposures.filter(e => e.availableAt <= state.K && state.sensors.find(q => q.id === e.sensorId).included)
      .sort((a, b) => b.availableAt - a.availableAt || a.sensorId.localeCompare(b.sensorId)).slice(0, 12);
    if (!rows.length) return `<p class="muted">No exposure from an analysis-enabled sensor has been delivered by K=${state.K}. Undelivered is not the same as empty.</p>`;
    const body = rows.map(e => {
      const d = e.registeredReturn;
      return `<tr><td style="color:${COLORS[e.sensorId]}">${e.sensorId}</td><td>${fmt(e.receivedAt, 0)}</td><td>${fmt(e.availableAt, 0)}</td>` +
        `<td>${e.mode}, ${fmt(e.headingRad / DEG, 0)}\u00b0 \u00b1${fmt(e.widthRad / DEG / 2, 0)}\u00b0</td>` +
        `<td>${e.measuredZ === null || e.measuredZ === undefined ? "<span class=\"muted\">censored (&lt; thr)</span>" : fmt(e.measuredZ, 2)}</td><td>${fmt(e.noise, 2)}</td><td>${fmt(e.threshold, 2)}</td>` +
        `<td>${d ? "detection " + fmt(d.bearing / DEG, 1) + "\u00b0 \u00b1" + fmt(d.sigma / DEG, 1) + "\u00b0" : "<span class=\"muted\">empty (searched, below threshold)</span>"}</td></tr>`;
    }).join("");
    return `<table><tr><th>Sensor</th><th>t_s</th><th>t_k</th><th>Window</th><th>z</th><th>Noise</th><th>Thresh</th><th>Outcome</th></tr>${body}</table>` +
      `<p class="muted">Newest 12 delivered exposures. Empty exposures are evidence that the window was searched; directions outside the window were not. Measured noise and z are what the receiver reported; nothing here labels jamming or deception.</p>`;
  }

  function renderInspector(post) {
    if (!state.cache || state.building || isPending()) return "";
    if (ext()) return state.sim ? renderExposureInspector() : "";
    const rows = [];
    for (const s of state.sensors) {
      if (!s.included) continue;
      const stream = state.cache.streams.get(s.id);
      const prefix = stream ? M.latestPrefix(stream, state.K) : null;
      if (!prefix) {
        rows.push(`<tr><td style="color:${COLORS[s.id]}">${s.id}</td><td colspan="5" class="muted">nothing delivered by K=${state.K}</td></tr>`);
        continue;
      }
      const o = prefix.observation;
      const summary = post && !post.blocked && !post.result.error ? post.summaries.get(s.id) : null;
      const bearing = fmt(o.bearing * 180 / Math.PI, 1) + "\u00b0";
      rows.push(`<tr><td style="color:${COLORS[s.id]}">${s.id}</td><td>${o.receivedAt}</td><td>${o.availableAt}</td><td>${bearing}</td>` +
        (summary ? `<td>[${interval(summary.emittedAt)}]</td><td>[${interval(summary.range)}]</td>` : `<td colspan="2" class="muted">no posterior</td>`) + "</tr>");
    }
    if (!rows.length) return `<p class="muted">No sensors included.</p>`;
    return `<table><tr><th>Sensor</th><th>t_s received</th><th>t_k delivered</th><th>Bearing</th><th>Emission epoch</th><th>Range</th></tr>${rows.join("")}</table>`;
  }

  function renderRange() {
    const r = state.range;
    dom.rangeCenterOut.textContent = String(r.center);
    const range = rangeStatus();
    const track = dom.rangeCenter;
    if (range.limit !== undefined) {
      const pct = clamp(range.limit / RANGE_MAX * 100, 0, 100);
      track.style.background = `linear-gradient(to right, #2c5a62 ${pct}%, #4a2a2a ${pct}%)`;
    } else {
      track.style.background = "";
    }
    let text = "";
    if (range.kind === "off") text = `<p class="muted">Off. When on, the interval applies to the newest delivered observation of the reference sensor.</p>`;
    else if (range.kind === "ok") {
      text = `<p>Range ${fmt(range.min, 0)}\u2013${fmt(range.max, 0)} from ${r.ref}, at reception t_s=${range.ts}. Physical limit R \u2264 c\u00b7t_s = ${fmt(range.limit, 0)} (source born at t=0); the shaded part of the slider exceeds it.${range.max > range.limit ? " The upper bound exceeds the limit, so only the part below it can matter." : ""}</p>`;
    } else text = notice(range.message, "bad");
    if (range.kind !== "off") text += `<p class="muted">Anything else (speed bound, grid extent) is a model assumption, not a physical constraint.</p>`;
    dom.rangeInfo.innerHTML = text;
  }

  function render() {
    dom.K.value = state.K;
    dom.Kout.textContent = state.K;
    dom.T.value = state.T;
    dom.Tout.textContent = state.T;
    dom.T.disabled = state.linked;
    dom.linked.checked = state.linked;
    dom.play.textContent = state.playing ? "Pause" : "Play";
    dom.play.setAttribute("aria-pressed", String(state.playing));
    dom.rebuild.disabled = false;
    dom.mode.value = state.mode;
    document.body.setAttribute("aria-busy", String(state.building));
    dom.extScenario.hidden = dom.extAnalyst.hidden = dom.extWarn.hidden = !ext();
    dom.baseNote.hidden = ext();
    refreshVisibility();
    for (const b of applyButtons) b.disabled = state.building || !isPending();

    const post = getPosterior();
    const projection = drawPlot(post);
    drawTimeline();
    dom.status.innerHTML = renderStatus(post, projection);
    dom.diag.innerHTML = renderDiag(post);
    dom.inspector.innerHTML = renderInspector(post);
    renderRange();
    if (state.built && state.cache) {
      const mb = ((state.cache.bytes || 0) + (state.cache.build && state.cache.build.geometryBytes || 0)) / 1048576;
      dom.buildInfo.textContent = `${ext() ? (state.built.kind === "warm" ? "Warm rebuild (geometry reused)" : "Cold build") : "Built"} in ${fmt(state.built.ms, 0)} ms: ${state.built.observations} ${ext() ? "exposures" : "observations"}, ${fmt(mb, 1)} MB cache (geometry + prefixes; a cold build briefly holds old and new, about double), \u03c3=${state.built.noise}\u00b0. Scenario, sensor-move and \u03c3 changes regenerate the experiment; analyst changes only rebuild the factors.`;
    } else dom.buildInfo.textContent = "Building initial experiment\u2026";
  }

  // ---------- controls ----------
  function buildSensorControls() {
    dom.sensors.innerHTML = "";
    for (const s of state.sensors) {
      const row = document.createElement("div");
      row.className = "sensor";
      row.innerHTML = `<label><input type="checkbox" id="inc-${s.id}" checked> <span class="sw" style="background:${COLORS[s.id]}"></span> Sensor ${s.id} <span class="muted">(analysis)</span></label>` +
        `<label for="x-${s.id}">x</label><input type="number" id="x-${s.id}" min="-240" max="240" step="1" value="${s.x}">` +
        `<label for="y-${s.id}">y</label><input type="number" id="y-${s.id}" min="-180" max="180" step="1" value="${s.y}">` +
        `<span class="muted">report delay ${s.delay}</span>`;
      dom.sensors.appendChild(row);
      $(`inc-${s.id}`).addEventListener("change", e => { s.included = e.target.checked; scheduleRender(); });
      const commit = () => {
        const x = Number($(`x-${s.id}`).value);
        const y = Number($(`y-${s.id}`).value);
        if (!Number.isFinite(x) || !Number.isFinite(y)) { showFatal(new Error(`Sensor ${s.id} coordinates must be numbers.`)); return; }
        s.x = clamp(x, BOUNDS.minX, BOUNDS.maxX);
        s.y = clamp(y, BOUNDS.minY, BOUNDS.maxY);
        syncSensorInputs();
        requestRebuild();
      };
      $(`x-${s.id}`).addEventListener("change", commit);
      $(`y-${s.id}`).addEventListener("change", commit);
    }
  }

  function syncSensorInputs() {
    for (const s of state.sensors) {
      $(`x-${s.id}`).value = s.x;
      $(`y-${s.id}`).value = s.y;
    }
  }

  function setK(value) {
    state.K = clamp(Math.round(value), 0, K_MAX);
    if (state.linked) state.T = state.K;
  }

  dom.K.addEventListener("input", () => { setK(Number(dom.K.value)); scheduleRender(); });
  dom.T.addEventListener("input", () => { state.T = clamp(Math.round(Number(dom.T.value)), 0, K_MAX); scheduleRender(); });
  dom.linked.addEventListener("change", () => {
    state.linked = dom.linked.checked;
    if (state.linked) state.T = state.K;
    scheduleRender();
  });
  dom.rebuild.addEventListener("click", requestRebuild);
  dom.sigma.addEventListener("keydown", e => { if (e.key === "Enter") requestRebuild(); });
  dom.sigma.addEventListener("input", () => {
    const value = Number(dom.sigma.value);
    state.sigmaDraft = value > 0 ? value : state.sigmaDraft;
    scheduleRender();
  });

  dom.rangeOn.addEventListener("change", () => { state.range.on = dom.rangeOn.checked; scheduleRender(); });
  dom.refSensor.addEventListener("change", () => { state.range.ref = dom.refSensor.value; scheduleRender(); });
  dom.rangeCenter.addEventListener("input", () => { state.range.center = Number(dom.rangeCenter.value); scheduleRender(); });
  dom.rangeHalf.addEventListener("input", () => {
    const value = Number(dom.rangeHalf.value);
    if (Number.isFinite(value) && value >= 0) state.range.half = value;
    scheduleRender();
  });
  for (const id of ["showRays", "showMean", "showTruth"]) {
    dom[id].addEventListener("change", () => { state[id] = dom[id].checked; scheduleRender(); });
  }

  // playback
  let playLast = 0;
  let playCarry = 0;
  function playFrame(now) {
    if (!state.playing) return;
    playCarry += (now - playLast) / 1000 * PLAY_STEPS_PER_SECOND;
    playLast = now;
    const steps = Math.floor(playCarry);
    if (steps > 0) {
      playCarry -= steps;
      setK(state.K + steps);
      if (state.K >= K_MAX) state.playing = false;
      scheduleRender();
    }
    if (state.playing) requestAnimationFrame(playFrame);
  }
  dom.play.addEventListener("click", () => {
    state.playing = !state.playing;
    if (state.playing) {
      if (state.K >= K_MAX) setK(0);
      playLast = performance.now();
      playCarry = 0;
      requestAnimationFrame(playFrame);
    }
    scheduleRender();
  });

  // dragging sensors on the plot
  let drag = null;
  function worldPoint(event) {
    const rect = dom.plot.getBoundingClientRect();
    return {
      x: BOUNDS.minX + (event.clientX - rect.left) / rect.width * (BOUNDS.maxX - BOUNDS.minX),
      y: BOUNDS.maxY - (event.clientY - rect.top) / rect.height * (BOUNDS.maxY - BOUNDS.minY),
      unitsPerPixel: (BOUNDS.maxX - BOUNDS.minX) / rect.width,
    };
  }
  dom.plot.addEventListener("pointerdown", event => {
    if (state.building) return;
    const p = worldPoint(event);
    let best = null;
    let bestDistance = 18 * p.unitsPerPixel;
    for (const s of state.sensors) {
      const d = Math.hypot(s.x - p.x, s.y - p.y);
      if (d <= bestDistance) { best = s; bestDistance = d; }
    }
    if (!best) return;
    drag = best;
    dom.plot.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  dom.plot.addEventListener("pointermove", event => {
    const p = worldPoint(event);
    if (!drag) {
      dom.plot.style.cursor = state.sensors.some(s => Math.hypot(s.x - p.x, s.y - p.y) <= 18 * p.unitsPerPixel) ? "grab" : "default";
      return;
    }
    drag.x = Math.round(clamp(p.x, BOUNDS.minX, BOUNDS.maxX));
    drag.y = Math.round(clamp(p.y, BOUNDS.minY, BOUNDS.maxY));
    syncSensorInputs();
    scheduleRender();
  });
  const endDrag = () => {
    if (!drag) return;
    drag = null;
    if (isPending()) requestRebuild();
  };
  dom.plot.addEventListener("pointerup", endDrag);
  dom.plot.addEventListener("pointercancel", endDrag);

  // ---------- extended controls ----------
  const visibles = [];
  const applyButtons = [];
  function refreshVisibility() {
    for (const v of visibles) v.el.hidden = !v.test();
  }

  // scope "scenario" regenerates the experiment; "analyst" only changes the analysis factors.
  function field(parent, spec) {
    const wrap = document.createElement("div");
    wrap.className = spec.kind === "range" ? "slider" : "frow";
    const id = spec.id;
    const label = `<label for="${id}">${spec.label}</label>`;
    let input;
    if (spec.kind === "select") {
      input = `<select id="${id}">${spec.options.map(o => `<option value="${o[0]}">${o[1]}</option>`).join("")}</select>`;
    } else if (spec.kind === "range") {
      input = `<input id="${id}" type="range" min="${spec.min}" max="${spec.max}" step="${spec.step}"><output id="${id}-out" for="${id}"></output>`;
    } else {
      input = `<input id="${id}" type="number" min="${spec.min}" ${spec.max !== undefined ? `max="${spec.max}"` : ""} step="${spec.step}">`;
    }
    wrap.innerHTML = label + input;
    parent.appendChild(wrap);
    const el = $(id);
    const read = () => (spec.kind === "select" ? el.value : Number(el.value));
    el.value = spec.get();
    const out = spec.kind === "range" ? $(id + "-out") : null;
    if (out) {
      out.textContent = String(spec.get());
      el.addEventListener("input", () => { out.textContent = el.value; });
    }
    el.addEventListener("change", () => {
      const value = read();
      if (spec.kind !== "select" && (!Number.isFinite(value) || value < Number(spec.min) || (spec.max !== undefined && value > Number(spec.max)))) {
        showFatal(new Error(`${spec.label}: enter a number from ${spec.min}${spec.max !== undefined ? " to " + spec.max : ""}.`));
        el.value = spec.get();
        return;
      }
      spec.set(value);
      scheduleRender();
    });
    if (spec.visible) visibles.push({ el: wrap, test: spec.visible });
    return el;
  }

  function aimField(parent, idPrefix, obj, contacts, scope, extraVisible) {
    const options = [["fixed", "fixed heading"]].concat(contacts.map(c => [c.id, `track ${c.label} (${c.x}, ${c.y})`]));
    field(parent, { id: idPrefix + "-aim", label: "Aim", kind: "select", options, scope, get: () => obj.aim, set: v => { obj.aim = v; }, visible: extraVisible });
    field(parent, { id: idPrefix + "-hdg", label: "Heading \u00b0", kind: "number", min: -360, max: 360, step: 1, scope,
      get: () => obj.headingDeg, set: v => { obj.headingDeg = v; }, visible: () => obj.aim === "fixed" && (!extraVisible || extraVisible()) });
    const note = document.createElement("p");
    note.className = "muted";
    parent.appendChild(note);
    visibles.push({ el: note, test: () => {
      const c = contactById(contacts, obj.aim);
      if (!c || (extraVisible && !extraVisible())) return false;
      note.textContent = `Known-contact fixture: aimed at declared estimate (${c.x}, ${c.y}), not at a true worldline.`;
      return true;
    } });
  }

  function deceiverFields(parent, idPrefix, d, scope, gate) {
    const on = () => (!gate || gate()) && d.mode !== "none";
    field(parent, { id: idPrefix + "-mode", label: "Deceiver", kind: "select", scope,
      options: [["none", "none"], ["conceal", "conceal"], ["displace", "displace"], ["jam", "jam"]], get: () => d.mode, set: v => { d.mode = v; }, visible: gate });
    aimField(parent, idPrefix, d, SENSOR_CONTACTS, scope, on);
    field(parent, { id: idPrefix + "-w", label: "Cone width \u00b0", kind: "range", min: 5, max: 180, step: 5, scope, get: () => d.widthDeg, set: v => { d.widthDeg = v; }, visible: on });
    field(parent, { id: idPrefix + "-att", label: "Attenuation a", kind: "range", min: 0, max: 1, step: 0.05, scope, get: () => d.attenuation, set: v => { d.attenuation = v; }, visible: () => on() && d.mode === "conceal" });
    field(parent, { id: idPrefix + "-pow", label: "Jam power", kind: "number", min: 0, step: 10000, scope, get: () => d.power, set: v => { d.power = v; }, visible: () => on() && d.mode === "jam" });
    field(parent, { id: idPrefix + "-bias", label: "Bias \u00b0", kind: "number", min: -90, max: 90, step: 1, scope, get: () => d.biasDeg, set: v => { d.biasDeg = v; }, visible: () => on() && d.mode === "displace" });
    field(parent, { id: idPrefix + "-t0", label: "Start (source time)", kind: "number", min: 0, max: 120, step: 1, scope, get: () => d.start, set: v => { d.start = v; }, visible: on });
    field(parent, { id: idPrefix + "-t1", label: "End (source time)", kind: "number", min: 0, max: 120, step: 1, scope, get: () => d.end, set: v => { d.end = v; }, visible: on });
  }

  function buildExtendedControls() {
    const scn = dom.extScenario.querySelector(".fields");
    field(scn, { id: "sc-bright", label: "Source brightness", kind: "number", min: 0, step: 10000, scope: "scenario", get: () => state.scn.source.brightness, set: v => { state.scn.source.brightness = v; } });
    field(scn, { id: "sc-refl", label: "Source reflectivity", kind: "number", min: 0, step: 0.1, scope: "scenario", get: () => state.scn.source.reflectivity, set: v => { state.scn.source.reflectivity = v; } });
    field(scn, { id: "sc-illum", label: "Illumination power (all active sensors)", kind: "number", min: 0, step: 1e8, scope: "scenario", get: () => state.scn.illumination, set: v => { state.scn.illumination = v; } });
    for (const sc of state.scn.sensors) {
      const box = document.createElement("details");
      box.open = sc.id === "A";
      box.innerHTML = `<summary style="color:${COLORS[sc.id]}">Sensor ${sc.id} settings</summary><div class="fields"></div>`;
      scn.appendChild(box);
      const f = box.querySelector(".fields");
      field(f, { id: `sn-${sc.id}-mode`, label: "Mode", kind: "select", options: [["passive", "passive"], ["active", "active (illuminates)"]], scope: "scenario", get: () => sc.mode, set: v => { sc.mode = v; } });
      field(f, { id: `sn-${sc.id}-w`, label: "Window width \u00b0 (full, internally swept)", kind: "range", min: 5, max: 360, step: 5, scope: "scenario", get: () => sc.widthDeg, set: v => { sc.widthDeg = v; } });
      aimField(f, `sn-${sc.id}`, sc, SOURCE_CONTACTS, "scenario");
    }
    const dec = document.createElement("details");
    dec.innerHTML = `<summary>Deceiver on the source (developer truth)</summary><div class="fields"></div>`;
    scn.appendChild(dec);
    deceiverFields(dec.querySelector(".fields"), "dc", state.scn.deceiver, "scenario");

    const an = dom.extAnalyst.querySelector(".fields");
    field(an, { id: "an-mode", label: "Inference", kind: "select", scope: "analyst",
      options: [["honest", "honest: assume no deceiver"], ["assume", "assume a deceiver (my hypothesis)"]], get: () => state.analyst.mode, set: v => { state.analyst.mode = v; } });
    field(an, { id: "an-bright", label: "Assumed source brightness", kind: "number", min: 0, step: 10000, scope: "analyst", get: () => state.analyst.brightness, set: v => { state.analyst.brightness = v; } });
    field(an, { id: "an-refl", label: "Assumed reflectivity", kind: "number", min: 0, step: 0.1, scope: "analyst", get: () => state.analyst.reflectivity, set: v => { state.analyst.reflectivity = v; } });
    field(an, { id: "an-life", label: "Assumed source lifetime end", kind: "number", min: 1, max: 120, step: 1, scope: "analyst", get: () => state.analyst.lifetime, set: v => { state.analyst.lifetime = v; } });
    const hyp = document.createElement("div");
    an.appendChild(hyp);
    deceiverFields(hyp, "ad", state.analyst.deceiver, "analyst", () => state.analyst.mode === "assume");
    const copy = document.createElement("button");
    copy.type = "button";
    copy.id = "an-copy";
    copy.textContent = "Developer shortcut: copy the true deceiver into my assumption";
    copy.addEventListener("click", () => {
      Object.assign(state.analyst.deceiver, state.scn.deceiver);
      state.analyst.mode = "assume";
      for (const v of ["an-mode", "ad-mode", "ad-aim", "ad-hdg", "ad-w", "ad-att", "ad-pow", "ad-bias", "ad-t0", "ad-t1"]) {
        const el = $(v);
        const map = { "an-mode": state.analyst.mode, "ad-mode": state.analyst.deceiver.mode, "ad-aim": state.analyst.deceiver.aim, "ad-hdg": state.analyst.deceiver.headingDeg,
          "ad-w": state.analyst.deceiver.widthDeg, "ad-att": state.analyst.deceiver.attenuation, "ad-pow": state.analyst.deceiver.power,
          "ad-bias": state.analyst.deceiver.biasDeg, "ad-t0": state.analyst.deceiver.start, "ad-t1": state.analyst.deceiver.end };
        el.value = map[v];
      }
      scheduleRender();
    });
    an.appendChild(copy);
    for (const panel of [dom.extScenario, dom.extAnalyst]) {
      const apply = document.createElement("button");
      apply.type = "button";
      apply.id = panel === dom.extScenario ? "apply-scenario" : "apply-analyst";
      apply.textContent = panel === dom.extScenario ? "Apply scenario (regenerates experiment)" : "Apply analyst assumptions";
      apply.addEventListener("click", requestRebuild);
      panel.querySelector(".fields").appendChild(apply);
      applyButtons.push(apply);
    }
  }

  dom.mode.addEventListener("change", () => {
    state.mode = dom.mode.value;
    state.sim = null;
    state.built = null;
    requestRebuild();
  });
  if (!HAS_EXT) {
    dom.mode.querySelector('option[value="extended"]').disabled = true;
    dom.modeNote.textContent = "Extended mode unavailable: sensor-model.js does not provide the extended API.";
  }

  buildSensorControls();
  buildExtendedControls();
  drawLegend();
  requestRebuild();
})();
