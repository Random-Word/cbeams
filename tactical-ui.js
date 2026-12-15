(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ?
    require("./ordinary-parameters.js") : root.CbeamsOrdinaryParameters);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TacticalUI = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Parameters) {
  "use strict";
  const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const clone = value => {
    if (value === null) return null;
    if (typeof value === "number") return Number.isFinite(value) ? value === 0 ? 0 : value : null;
    if (typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(x => x === undefined || typeof x === "symbol" || typeof x === "function" ? null : clone(x));
    const out = {};
    for (const k of Object.keys(value)) if (value[k] !== undefined && typeof value[k] !== "symbol" && typeof value[k] !== "function") out[k] = clone(value[k]);
    return out;
  };
  const canvasStyle = Object.freeze({
    labelFont: '500 12px "IBM Plex Sans Condensed", "Arial Narrow", sans-serif',
    numberFont: '12px "IBM Plex Mono", ui-monospace, Menlo, monospace',
    reference: 1, secondary: 1.5, primary: 2,
  });
  function fontsReady(redraw) {
    if (typeof document === "undefined" || !document.fonts) return Promise.resolve();
    return Promise.all([
      ...[400, 500, 600].map(w => document.fonts.load(`${w} 13px "IBM Plex Sans Condensed"`)),
      ...[400, 500].map(w => document.fonts.load(`${w} 12px "IBM Plex Mono"`)),
    ]).then(() => document.fonts.ready).then(redraw).catch(() => redraw());
  }
  function glowStroke(ctx, width = canvasStyle.secondary) {
    ctx.save(); ctx.lineWidth = width;
    ctx.shadowColor = `color-mix(in srgb, ${ctx.strokeStyle} 55%, transparent)`; ctx.shadowBlur = 5;
    ctx.stroke(); ctx.shadowBlur = 0; ctx.stroke(); ctx.restore();
  }
  function mapGlyphKind(object) {
    if (Number.isInteger(object.toLayer)) return object.toLayer > object.layer ? "gateway-up" : "gateway-down";
    // Archived render frames retain public IDs but may omit the body's kind.
    const kind = object.kind || (object.id === "star" ? "star" : /^planet-\d+-moon-\d+$/.test(object.id) ? "moon" : "planet");
    return kind === "star" || kind === "moon" || kind === "relic-fix" || kind === "relic-candidate" ? kind : "planet";
  }
  function mapGlyphRadius(object, projectedRadius = 0) {
    const kind = mapGlyphKind(object);
    if (kind.startsWith("gateway-")) return 7;
    if (kind.startsWith("relic-")) return 12;
    const minimum = kind === "moon" ? 8 : 9, growth = kind === "moon" ? 1 : 3;
    return minimum + Math.min(growth, Math.sqrt(Math.max(0, projectedRadius)) * .35);
  }
  const bodyInks = { planet: "#8ec9eb", moon: "#b2c8d6", star: "#ffbd38" };
  function bodyColor(body) { return bodyInks[mapGlyphKind(body)]; }
  function relicMarkerKind(relic, bodyId) {
    if (!relic || relic.securedSites?.[bodyId]) return null;
    if ([relic.location, relic.fix, ...(relic.anchored?.fixes || [])].some(f =>
      f?.bodyId === bodyId && (f.kind === "body" || !f.kind))) return "relic-fix";
    return relic.candidates?.some(c => c.bodyId === bodyId) ||
      relic.anchored?.candidates?.some(c => c.bodyId === bodyId) ? "relic-candidate" : null;
  }
  function traceMapGlyph(ctx, kind, q, radius) {
    const { x, y } = q, r = radius;
    ctx.beginPath();
    if (kind.startsWith("gateway-")) {
      const direction = kind === "gateway-up" ? -1 : 1;
      for (const offset of [-2.5, 2.5]) {
        ctx.moveTo(x - r, y + offset - direction * 2.5);
        ctx.lineTo(x, y + offset + direction * 2.5);
        ctx.lineTo(x + r, y + offset - direction * 2.5);
      }
    } else if (kind === "relic-fix") {
      ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r);
      ctx.lineTo(x - r, y); ctx.closePath();
    } else if (kind === "relic-candidate") {
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        ctx.moveTo(x + sx * (r - 4), y + sy * r);
        ctx.lineTo(x + sx * r, y + sy * r);
        ctx.lineTo(x + sx * r, y + sy * (r - 4));
      }
    } else if (kind === "moon") {
      ctx.arc(x, y, r, Math.PI * .3, Math.PI * 1.7);
    } else {
      ctx.arc(x, y, r, 0, Math.PI * 2);
      if (kind === "planet") {
        ctx.moveTo(x - r, y); ctx.lineTo(x + r, y);
      }
    }
  }
  function mapGlyph(ctx, object, q, radius = mapGlyphRadius(object), options = {}) {
    const kind = mapGlyphKind(object), gateway = kind.startsWith("gateway-");
    ctx.save(); ctx.setLineDash([]); ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.shadowBlur = 0;
    const world = kind === "planet" || kind === "moon";
    ctx.strokeStyle = options.color || (kind.startsWith("relic-") ? "#baabed" : bodyInks[kind] || "#ffbd38");
    if (world) {
      // Keep the hit glyph compact, but show the surface to scale at orbital zoom.
      radius = Math.max(radius, options.surfaceRadius || 0);
      const light = ctx.createLinearGradient(q.x - radius, q.y - radius * .4, q.x + radius, q.y + radius * .4);
      light.addColorStop(0, kind === "moon" ? "#7995a8" : "#4485aa");
      light.addColorStop(.52, kind === "moon" ? "#263e4e" : "#153b54");
      light.addColorStop(1, "#081724");
      ctx.fillStyle = light;
      ctx.beginPath(); ctx.arc(q.x, q.y, radius, 0, Math.PI * 2); ctx.fill();
    } else if (kind === "star") {
      ctx.fillStyle = ctx.strokeStyle; ctx.beginPath(); ctx.arc(q.x, q.y, radius * .46, 0, Math.PI * 2); ctx.fill();
    }
    traceMapGlyph(ctx, kind, q, radius);
    const width = options.width ?? (gateway ? 1 : canvasStyle.secondary);
    if (world || options.glow === false) { ctx.lineWidth = width; ctx.stroke(); }
    else glowStroke(ctx, width);
    ctx.restore();
    return kind;
  }
  function mapText(ctx, text, x, y, font = canvasStyle.labelFont) {
    ctx.save(); ctx.font = font; ctx.shadowBlur = 6;
    ctx.shadowColor = `color-mix(in srgb, ${ctx.fillStyle} 35%, transparent)`;
    ctx.fillText(text, x, y); ctx.restore();
  }
  function selectionBrackets(ctx, center, radius = 11) {
    ctx.save(); ctx.strokeStyle = "#00e5ff"; ctx.setLineDash([]); ctx.beginPath();
    for (const x of [-1, 1]) for (const y of [-1, 1]) {
      ctx.moveTo(center.x + x * (radius - 5), center.y + y * radius);
      ctx.lineTo(center.x + x * radius, center.y + y * radius);
      ctx.lineTo(center.x + x * radius, center.y + y * (radius - 5));
    }
    glowStroke(ctx, canvasStyle.secondary); ctx.restore();
  }
  function burnPie(ctx, center, power, colors) {
    const fraction = Math.max(0, Math.min(1, power)), r = 6.5;
    ctx.save(); ctx.fillStyle = "#031321"; ctx.beginPath(); ctx.arc(center.x, center.y, r, 0, Math.PI * 2); ctx.fill();
    const [low, high, mix] = fraction <= .5 ? [colors.cyan, colors.amber, fraction * 200] :
      [colors.amber, colors.bad, (fraction - .5) * 200];
    ctx.fillStyle = `color-mix(in srgb, ${low} ${100 - mix}%, ${high} ${mix}%)`;
    ctx.beginPath(); ctx.moveTo(center.x, center.y);
    ctx.arc(center.x, center.y, r, -Math.PI / 2, -Math.PI / 2 + fraction * Math.PI * 2); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = colors.cyan; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(center.x, center.y, r, 0, Math.PI * 2); ctx.stroke(); ctx.restore();
  }
  function selectionHullRect(point, margin = 25) {
    const radius = 11 + margin;
    return { left: point.x - radius, right: point.x + radius, top: point.y - radius, bottom: point.y + radius };
  }
  function calloutTether(rect, hull) {
    const from = { x: Math.max(rect.left, Math.min(rect.right, hull.x)),
      y: Math.max(rect.top, Math.min(rect.bottom, hull.y)) };
    const dx = from.x - hull.x, dy = from.y - hull.y, gap = Math.hypot(dx, dy);
    if (gap <= 48) return null;
    const f = 12 / Math.max(Math.abs(dx), Math.abs(dy));
    return { from, to: { x: hull.x + dx * f, y: hull.y + dy * f }, gap };
  }
  function dockCallout({ anchor, width, height, viewport, obstacles = [], segments = [], nearSegments = [],
    points = [], hulls = [], cycle = 0, direction, preferred, separation, avoidOverlap = false }) {
    const gap = separation ?? (hulls.length ? 40 : 30), hullRects = hulls.map(p => selectionHullRect(p));
    const anchorInside = anchor.x >= 0 && anchor.x <= viewport.width && anchor.y >= 0 && anchor.y <= viewport.height;
    const clamp = p => ({ x: Math.max(8, Math.min(viewport.width - width - 8, p.x)),
      y: Math.max(76, Math.min(viewport.height - height - 12, p.y)) });
    const sides = [[-width - gap, -height / 2], [gap, -height / 2]];
    const corners = [[gap, -height - gap], [-width - gap, -height - gap], [gap, gap], [-width - gap, gap]];
    const offsets = [...((anchorInside && hulls.length) || height > 300 ? [...sides, ...corners] : [...corners, ...sides]),
      [-width / 2, -height - gap], [-width / 2, gap]];
    const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
      Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    const positions = offsets.map(([x, y]) => clamp({ x: anchor.x + x, y: anchor.y + y }));
    if (preferred) positions.unshift(clamp(preferred));
    for (const r of obstacles) positions.push(
      clamp({ x: anchor.x - width / 2, y: r.top - height - 14 }),
      clamp({ x: anchor.x - width / 2, y: r.bottom + 14 }),
      clamp({ x: r.left - width - 14, y: anchor.y - height / 2 }),
      clamp({ x: r.left - width - 14, y: r.top - height - 14 }),
      clamp({ x: r.right + 14, y: anchor.y - height / 2 }));
    const intersects = (p, r) => overlap(r, { left: p.x, right: p.x + width, top: p.y, bottom: p.y + height });
    const hullClear = p => !hullRects.some(r => intersects(p, r));
    const obstructed = p => obstacles.some(r => intersects(p, r));
    if (preferred || !positions.some(p => hullClear(p) && (!avoidOverlap || !obstructed(p)))) {
      const xs = new Set([8, viewport.width - width - 8, preferred?.x ?? anchor.x - width / 2]),
        ys = new Set([76, viewport.height - height - 12, preferred?.y ?? anchor.y - height / 2]);
      for (const r of avoidOverlap ? [...hullRects, ...obstacles] : hullRects) {
        xs.add(r.left - width - 1); xs.add(r.right + 1);
        ys.add(r.top - height - 1); ys.add(r.bottom + 1);
      }
      for (const x of xs) for (const y of ys) positions.push(clamp({ x, y }));
    }
    const unique = [...new Map(positions.map(p => [`${p.x}:${p.y}`, p])).values()];
    const candidates = unique.map((p, index) => {
      const r = { left: p.x, top: p.y, right: p.x + width, bottom: p.y + height };
      const area = obstacles.reduce((n, o) => n + overlap(r, o), 0),
        crossings = segments.filter(([a, b]) => segmentIntersectsRect(a, b, r, 14)).length,
        nearby = nearSegments.filter(([a, b]) => segmentIntersectsRect(a, b, r, 14)).length,
        covered = points.filter(q => q.x > r.left - (q.clearance ?? 24) && q.x < r.right + (q.clearance ?? 24) &&
          q.y > r.top - (q.clearance ?? 24) && q.y < r.bottom + (q.clearance ?? 24)).length;
      const distance = Math.hypot(Math.max(r.left - anchor.x, anchor.x - r.right, 0), Math.max(r.top - anchor.y, anchor.y - r.bottom, 0));
      return { ...p, index, area, distance, nearby, hullClear: hullClear(p), clear: !area && !crossings && !nearby && !covered,
        score: area * 100 + crossings * 100000 + nearby * 1000000 + covered * 200000 +
          (preferred ? Math.hypot(p.x - preferred.x, p.y - preferred.y) :
            Math.hypot(Math.max(r.left - anchor.x, anchor.x - r.right, 0), Math.max(r.top - anchor.y, anchor.y - r.bottom, 0)) +
            (direction ? Math.max(0, (p.x + width / 2 - anchor.x) * direction.x + (p.y + height / 2 - anchor.y) * direction.y) : 0)) };
    }).sort((a, b) => a.score - b.score || a.index - b.index);
    const unobstructed = avoidOverlap && candidates.some(p => p.hullClear && !p.area);
    const eligible = candidates.filter(p => p.hullClear && (!unobstructed || !p.area));
    const localClear = hulls.length && !preferred && anchorInside ? eligible.filter(p => p.distance <= Math.max(80, gap * 1.5) && p.clear) : [];
    const localWide = localClear.length ? localClear :
      (hulls.length && !preferred && anchorInside ? eligible.filter(p => p.distance <= Math.max(240, gap * 3.5) && !p.area && !p.nearby) : []);
    const local = localWide.length ? localWide :
      (hulls.length && !preferred ? eligible.filter(p => p.distance <= Math.max(80, gap * 1.5)) : []);
    const near = local.length ? local : eligible, protectedClear = near.filter(p => !p.nearby);
    const choices = protectedClear.length ? protectedClear : near;
    const sideCandidates = !preferred && hulls.length && anchorInside ?
      choices.filter(p => p.x + width <= anchor.x - 36 || p.x >= anchor.x + 36) : [];
    const pool = sideCandidates.length ? sideCandidates : choices, clear = pool.filter(p => p.clear),
      available = clear.length ? clear : pool;
    if (cycle && available.length === 1) available.push(...eligible.filter(p => p.clear && p !== available[0]));
    if (!available.length) return null;
    return available[((cycle % available.length) + available.length) % available.length];
  }
  const glyphs = {
    patterns: ["Patterns", "#8ce7ff", "M4 13L9 10V16Z M10 13H14 M16 6H21V10H16Z M16 16H21V20H16Z M14 13L16 8 M14 13L16 18"],
    squadron: ["Squadrons", "", "M12 2L21 7V17L12 22L3 17V7Z M12 7V12L7 16 M12 12L17 16"],
    "squadron-leader": ["Squadron leader", "", "M12 2L15 9L22 9L16.5 14L18.5 21L12 17L5.5 21L7.5 14L2 9L9 9Z"],
    "squadron-edit": ["Edit squadron", "", "M15 5L19 9M4 20L5 15L17.5 2.5L21.5 6.5L9 19Z"],
    "squadron-dissolve": ["Dissolve squadron", "", "M8 3L3 6V12L8 15L13 12V6Z M16 9L21 12V18L16 21L11 18 M19 3L5 21"],
    formation: ["Coordinated approach", "#00e5ff", "M4 17L4 13L7 15Z M10 8L10 4L13 6Z M16 17L16 13L19 15Z M5 11L11 2L17 11"],
    "formation-line": ["Line abreast", "#00e5ff", "M3 16L3 10L6 13Z M10 16L10 10L13 13Z M17 16L17 10L20 13Z M3 6L20 6"],
    "formation-column": ["Column", "#00e5ff", "M10 7L10 1L13 4Z M10 15L10 9L13 12Z M10 23L10 17L13 20Z"],
    "formation-wedge": ["Wedge", "#00e5ff", "M10 7L10 1L13 4Z M4 17L4 11L7 14Z M16 17L16 11L19 14Z M1 22L1 16L4 19Z M19 22L19 16L22 19Z"],
    "formation-custom": ["Custom slots", "#00e5ff", "M2 20L2 4 M2 20L20 20 M7 12L11 12L11 16L7 16Z M14 4L18 4L18 8L14 8Z M15 18L19 18L19 22L15 22Z"],
    drive: ["Drive", "#d7e9ed", "M8 5L21 12L8 19Z M3 8H5M1 12H5M3 16H5", "Thrust. Each drive adds rated force and, like every module, unit mass; acceleration is total drive force over total module mass."],
    sensor: ["Sensor", "#69daca", "M3 6Q3 21 18 21M3 6L18 21M9 15L15 9M14 5Q19 5 19 10M14 1Q23 1 23 10", "Directional observation. Narrower arcs concentrate sensitivity; active sensing can measure range."],
    "sensor-listen": ["Passive sensor", "", "M3 6Q3 21 18 21M3 6L18 21M9 15L17 7M15 5L19 9"],
    laser: ["Laser", "#efa17c", "M2 19L7 14L10 17L5 22Z M9 15L21 3 M16 4L17 7 M20 8L23 9", "Light-speed fire, aimed using delivered contact estimates. Your raised shield can block outgoing shots."],
    shield: ["Shield", "#8cadf0", "M5 4Q12 0 19 4L18 13Q16 18 12 21Q8 18 6 13Z", "Directional deflection: capacity 130, recharge 12/s after 30 s without hits per module. A narrow protected arc is stronger; blasts bypass shields."],
    deceiver: ["Deceiver", "#e69ddd", "M2 13L8 5L14 13L8 21Z M13 5L19 13L13 21M18 5L23 13L18 21", "Conceal, displace or jam. Aim toward the observers you intend to deceive."],
    warhead: ["Warhead", "#dfc273", "M12 3L22 20L2 20Z M12 10L12 14 M12 17L12 18", "A physical explosive payload, not a remote damage command. Blast can affect allies."],
    capture: ["Capture", "#c2a5ff", "M7 3H3V21H7 M17 3H21V21H17 M7 12L12 6L17 12L12 18Z", "One relic slot. Use a public starting site or independently surveyed site, subject to your own contradictory evidence. Excavate in low orbit for <span data-rule='excavationDwell'>3600</span> s, then sustain <span data-rule='captureDwell'>300</span> s final coupling. Loose cargo pickup takes 20 s."],
    site: ["Public starting site", "#c2a5ff", "M2 12L12 2L22 12L12 22Z"],
    course: ["Plot route", "#00e5ff", "M2 20H8Q12 20 12 16V10Q12 6 16 6H22 M17 1L22 6L17 11 M4 17V23"],
    flight: ["Flight editor", "#00e5ff", "M2 16H8V22H2Z M8 16L20 4 M11 4H20V13"],
    orders: ["Orders", "", "M3 3H8V8H3Z M12 5H22M3 13H8V18H3Z M12 15H21M12 20H17"],
    captain: ["Captain", "", "M8 12A5 5 0 1 1 16 12 M3 21Q3 14 12 14T21 21 M5 5H19"],
    "quantum-endpoint": ["Quantum endpoint", "#b0bec9", "M9 12A4 4 0 1 1 1 12A4 4 0 1 1 9 12 M23 12A4 4 0 1 1 15 12A4 4 0 1 1 23 12 M9 12L15 12", "Legacy tactical link hardware. A quantum link requires paid endpoints at both ends."],
    fit: ["Fit view", "", "M9 3L3 3L3 9 M15 3L21 3L21 9 M3 15L3 21L9 21 M21 15L21 21L15 21"],
    search: ["Quick-find", "", "M15 10A5 5 0 1 1 5 10A5 5 0 1 1 15 10 M14 14L21 21"],
    overview: ["Strategic overview", "#00e5ff", "M10 12L15 6M10 12L15 18 M2 12L6 8L10 12L6 16Z M15 3H21V9H15Z M15 15H21V21H15Z"],
    labels: ["Labels", "", "M3 5H21 M12 5V20 M8 20H16 M3 5V8 M21 5V8"],
    uncertainty: ["Uncertainty", "", "M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12 M12 2V4 M12 20V22 M2 12H4 M20 12H22"],
    resetEntry: ["Reset fleet entry", "", "M3 4H21 M12 4V20 M7 15L12 20L17 15 M5 10H7 M17 10H19"],
    focus: ["Focus selection", "", "M12 1L12 6 M12 18L12 23 M1 12L6 12 M18 12L23 12 M18 12A6 6 0 1 1 6 12A6 6 0 1 1 18 12"],
    follow: ["Follow selection", "", "M4 10A8 8 0 1 1 7 19 M4 4L4 10L10 10 M12 9L15 12L12 15L9 12Z"],
    coast: ["Coast", "", "M3 12L7 12 M10 12L14 12 M17 12L21 12 M18 9L21 12L18 15"],
    "hold-reserve": ["Hold idle hulls in reserve", "", "M3 4V21H21V4 M9 5V15 M15 5V15"],
    "continue-orders": ["Continue remaining", "#53ffa8", "M2 5H11V14H19 M15 10L20 14L15 18 M2 11H5M2 17H5"],
    "turn-log": ["Turn log", "", "M5 3H15L20 8V21H5Z M15 3V8H20 M8 11H16 M8 15H16 M8 18H13"],
    bell: ["Wake rules", "", "M5 17H19L17 14V9A5 5 0 0 0 7 9V14Z M10 20Q12 23 14 20"],
    "order-status": ["Planning status", "", "M12 2L22 12L12 22L2 12Z M12 7V12 M12 16V17"],
    "orders-ready": ["All ships addressed", "", "M5 12L10 17L19 7"],
    "roster-chevron": ["List all ships awaiting orders", "", "M6 9L12 15L18 9"],
    burn: ["Burn", "", "M4 19L18 5 M10 5L18 5L18 13 M3 13L7 17"],
    rendezvous: ["Rendezvous / orbit", "", "M20 12A8 8 0 1 1 12 4 M15 2L21 4L18 9 M14 12A2 2 0 1 1 10 12A2 2 0 1 1 14 12"],
    escape: ["Extract", "", "M12 3A9 9 0 1 0 21 12 M12 12L22 2 M16 2L22 2L22 8"],
    intercept: ["Intercept", "", "M2 20L19 3 M2 4L20 20 M13 3L19 3L19 9 M16 20L20 20L20 16"],
    strike: ["Strike", "#ffbd69", "M12 2L12 7 M12 17L12 22 M2 12L7 12 M17 12L22 12 M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12 M13 8L10 12.5L12.5 12.5L11 16"],
    lock: ["Sealed", "", "M6 10L18 10L18 21L6 21Z M8 10L8 6A4 4 0 0 1 16 6L16 10 M12 14L12 17"],
    draft: ["Draft change", "", "M12 3L22 21L2 21Z"],
    undo: ["Undo changes", "", "M3 10L15 10A5 5 0 0 1 15 20 M8 5L3 10L8 15"],
    redo: ["Redo changes", "", "M21 10L9 10A5 5 0 0 0 9 20 M16 5L21 10L16 15"],
    duplicate: ["Duplicate", "", "M9 8H20V20H9Z M15 5H5V16"],
    refresh: ["Refresh", "", "M20 10A8 8 0 1 0 20 15 M20 4V10H14"],
    revert: ["Revert all drafts", "", "M4 4L4 10L10 10 M4 10A8 8 0 1 1 5 18 M9 14L15 20 M15 14L9 20"],
    trash: ["Return modules", "", "M3 6L21 6 M9 6L9 3L15 3L15 6 M6 6L7 21L17 21L18 6 M10 10L10 17 M14 10L14 17"],
    help: ["Instrument glossary", "", "M20 12A8 8 0 1 1 4 12A8 8 0 1 1 20 12 M9 9C9 5 16 6 15 10L12 13 M12 16L12 17"],
    layers: ["Layers / intelligence", "", "M2 8L12 2L22 8L12 14Z M2 13L12 19L22 13 M5 19L12 23L19 19"],
    eye: ["Faded layer visibility", "", "M2 12Q12 1 22 12Q12 23 2 12Z M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12"],
    eyeOff: ["Hidden layer", "", "M2 12Q12 1 22 12Q12 23 2 12Z M15 12A3 3 0 1 1 9 12A3 3 0 1 1 15 12 M3 3L21 21"],
    assembly: ["Fleet assembly", "", "M10 7A3 3 0 1 1 4 7A3 3 0 1 1 10 7 M20 7A3 3 0 1 1 14 7A3 3 0 1 1 20 7 M15 17A3 3 0 1 1 9 17A3 3 0 1 1 15 17"],
    separate: ["Separate selected modules", "", "M10 7L7 7L7 17L10 17 M14 7L17 7L17 17L14 17 M7 12L1 12 M4 9L1 12L4 15 M17 12L23 12 M20 9L23 12L20 15"],
    dock: ["Choose friendly docking target", "", "M8 7L10 7L10 17L8 17 M16 7L14 7L14 17L16 17 M1 12L7 12 M4 9L7 12L4 15 M23 12L17 12 M20 9L17 12L20 15"],
    play: ["Play", "", "M7 3L21 12L7 21Z"],
    pause: ["Pause", "", "M7 4L7 20 M17 4L17 20"],
    previous: ["Previous decision", "", "M21 4L9 12L21 20Z M4 4L4 20"],
    next: ["Skip to result", "", "M3 4L15 12L3 20Z M20 4L20 20"],
    disclose: ["Expand layer list", "", "M9 6L15 12L9 18"],
    plus: ["Zoom in", "", "M12 4L12 20 M4 12L20 12"],
    minus: ["Zoom out", "", "M4 12L20 12"],
    waypoint: ["Waypoint", "", "M12 3L21 12L12 21L3 12Z M9 12L15 12 M12 9L12 15"],
    menu: ["Menu", "", "M4 6L20 6 M4 12L20 12 M4 18L20 18"],
    close: ["Cancel", "", "M5 5L19 19 M5 19L19 5"],
    check: ["Confirmed", "", "M4 12L9 17L20 6"],
    sequence: ["Plot flight sequence", "", "M2 18L8 6L15 16L22 4 M5 6L11 6 M12 16L18 16 M19 4L23 4"],
    exitPlot: ["Exit sequence editing", "", "M13 5H4V19H13 M9 12H21 M17 8L21 12L17 16"],
    translate: ["Translate through gateway", "#ffbd38", "M8 3H4V8 M4 16V21H8 M16 3H20V8 M20 16V21H16 M1 12H16 M12 8L16 12L12 16", "Arm a public adjacent-layer gateway. Crossing its 2000 km local aperture translates position, not velocity. Gates do not activate just because you approach them."],
    "crash-translate": ["Emergency crash translation", "", "M12 3L22 21L2 21Z M12 8L12 14 M12 17L12 18", "Coast for a 10-second spool detectable in both layers, then jump to the corresponding position. Destroys half the live drives, rounded up in module-ID order. Can strand the ship. Relic carriers cannot translate."],
    emergency: ["Emergency power", "#ffbd69", "M13 2L5 14L11 14L9 22L19 9L13 9L15 2Z", "1.5× rated drive thrust while engaged. Each drive heats while overdriven and cools at or below rated thrust; hot drives can burn out (destroyed). Plotted heat and burnout risk assume no burnout occurs. Brighter drive emission."],
    terminal: ["Strike · emergency power", "#ffbd69", "M12 2L12 7 M12 17L12 22 M2 12L7 12 M17 12L22 12 M17 12A5 5 0 1 1 7 12A5 5 0 1 1 17 12 M13 8L10 12.5L12.5 12.5L11 16", "Explicit terminal homing on emergency power against a chosen delivered ranged contact. Requires live warhead hardware; estimated fuse range is not a confirmed hit."],
    evasive: ["Evasive manoeuvre", "#ffbd69", "M3 20L7 14L5 11L10 7L8 4L12 2 M14 20L18 14L16 11L21 7", "Seeded lateral jinks perpendicular to your velocity, unpredictable to opposing trackers, on emergency power by default."],
    precision: ["Numerical precision", "", "M4 5L20 5 M4 12L20 12 M4 19L20 19 M8 2L8 8 M16 9L16 15 M10 16L10 22"],
    box: ["Box selection", "", "M8 3L3 3L3 8 M16 3L21 3L21 8 M3 16L3 21L8 21 M21 16L21 21L16 21 M9 9L15 9L15 15L9 15Z"],
  };
  function icon(type, label) {
    const g = glyphs[type] || glyphs.focus;
    return `<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${g[1] ? ` style="color:${g[1]}"` : ""}><path d="${g[2]}"/></svg>${label ? `<span class="sr-only">${escape(label)}</span>` : ""}`;
  }
  function moduleBubble(type, { label = glyphs[type]?.[0], tip, title, cargo, destroyed = false, damaged = false, attrs = "" } = {}) {
    const cls = `module-bubble${destroyed ? " destroyed" : damaged ? " damaged" : ""}`;
    return `<button type="button" class="${cls}" aria-label="${escape(label)}"${tip ? ` data-tip="${escape(tip)}"` : ""}${
      title ? ` title="${escape(title)}"` : ""} ${attrs}>${icon(type)}${cargo ? icon("capture") : ""}</button>`;
  }
  function modulePaletteItem(type, cost, { label = `Add ${glyphs[type][0]}`, tip, attrs = "" } = {}) {
    return `<button type="button" aria-label="${escape(label)}" data-tip="${escape(tip)}" ${attrs}>${icon(type)}<small>${cost}</small></button>`;
  }
  function makeModuleGhost(type) {
    const ghost = document.createElement("div"); ghost.className = "module-ghost";
    ghost.innerHTML = icon(type || "assembly"); document.body.append(ghost);
    return ghost;
  }
  function nextModuleTarget(list, current, key, reverse) {
    const at = list.indexOf(current), step = reverse || key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
    return list[at < 0 ? step < 0 ? list.length - 1 : 0 : (at + step + list.length) % list.length];
  }
  function moduleStrip(modules) {
    return Object.entries(modules).filter(([k, n]) => glyphs[k] && n > 0).map(([k, n]) =>
      `<span class="module-count" data-tip="${escape(glyphs[k][0])}: ${n}" aria-label="${n} ${escape(glyphs[k][0])}">${icon(k)}<b>${n}</b></span>`).join("");
  }
  function controlAvailability(el, reasons) {
    const old = el.dataset.unavailableReason;
    const tip = el.dataset.tip === old ? el.dataset.availableTip ?? el.title : el.dataset.tip || el.title;
    el.dataset.availableTip = tip || "";
    el.dataset.unavailableReason = reasons.join("\n");
    el.dataset.tip = reasons.length ? reasons.join("\n") : tip || "";
    if (reasons.length) el.removeAttribute("title");
    else el.title = el.dataset.tip;
    el.disabled = false;
    el.setAttribute("aria-disabled", String(!!reasons.length));
    if (reasons.length) el.setAttribute("aria-description", reasons.join("; "));
    else el.removeAttribute("aria-description");
    if (el.matches("input,textarea")) el.readOnly = !!reasons.length;
  }
  function deployFeedback(button, chip, issues, pending = false, holds = []) {
    controlAvailability(button, [...holds, ...issues, ...(pending ? ["Checking the fleet with the match server."] : [])]);
    button.removeAttribute("title");
    chip.hidden = !issues.length && !pending;
    chip.textContent = issues.length ? `${issues.length} ${issues.length === 1 ? "issue" : "issues"}` : "Checking fleet…";
  }
  function guardAvailability(root, announceBlocked) {
    function block(e) {
      const el = e.target.closest('[aria-disabled="true"]');
      if (!el || !root.contains(el)) return;
      if (e.type === "keydown" && ["Tab", "Escape"].includes(e.key)) return;
      if (e.type === "keydown" && !el.matches("input,textarea,select") &&
        !["Enter", " ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(e.key)) return;
      if (e.type === "pointerdown") el.focus();
      if (e.type === "keydown" && ["Enter", " "].includes(e.key)) announceBlocked?.(el);
      e.preventDefault(); e.stopImmediatePropagation();
    }
    for (const type of ["pointerdown", "click", "keydown", "beforeinput", "input", "change", "wheel"])
      root.addEventListener(type, block, { capture: true, passive: false });
  }
  const RAIL_COLUMNS = 2, KIT_RESERVE_WIDTH = 244;
  const railTipClearance = ".module-palette,.planner,#fleetCard .instrument-heading,#deployment .instrument-heading,.ship-rail .expanded .cluster-modules";
  // Widest rect the assembly rail can occupy; default deployment framing keeps the entry clear of it.
  function railReserve(field) {
    if (!field?.getClientRects().length) return null;
    const r = field.getBoundingClientRect(), column = parseFloat(getComputedStyle(field).getPropertyValue("--rail-column")) || 208;
    const right = Math.max(r.right, r.left + RAIL_COLUMNS * column + 28);
    return { left: r.left, top: r.top, bottom: r.bottom, right, kitRight: right + KIT_RESERVE_WIDTH };
  }
  function compositionGlyph(modules) {
    const parts = Object.entries(modules).filter(([k]) => glyphs[k]).flatMap(([type, count]) => Array(count).fill(type));
    return `<svg class="glyph composition-glyph" viewBox="0 0 48 48" fill="none" aria-hidden="true">${parts.map((type, i) => {
      const a = i * Math.PI * 2 / parts.length - Math.PI / 2, x = 24 + 15 * Math.cos(a), y = 24 + 15 * Math.sin(a);
      return `<path data-composition-module="${type}" d="${glyphs[type][2]}" transform="translate(${x - 3},${y - 3}) scale(.25)" stroke="${glyphs[type][1]}" stroke-width="1" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/>`;
    }).join("")}</svg>`;
  }
  const wheelFactor = e => Math.exp(-Math.max(-350, Math.min(350, e.deltaY * (e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 240 : 1))) * 0.00405);
  function zoomAt(camera, width, height, point, factor, min = 0.000001, max = 60) {
    const x = camera.x + (point.x - width / 2) / camera.scale, y = camera.y - (point.y - height / 2) / camera.scale;
    const scale = Math.max(min, Math.min(max, camera.scale * factor));
    return { x: x - (point.x - width / 2) / scale, y: y + (point.y - height / 2) / scale, scale };
  }
  function orbitArrowCount(radius) { return radius < 120 ? 0 : Math.max(0, Math.min(8, Math.floor(2 * Math.PI * radius / 90))); }
  function orbitArrowSize(radius) { return orbitArrowCount(radius) ? 4 : 0; }
  function draftOrbit(ctx, x, y, radius, direction = 1) {
    ctx.save();
    ctx.strokeStyle = "#00e5ff"; ctx.lineWidth = canvasStyle.secondary;
    ctx.setLineDash([6, 4]); ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]); ctx.beginPath();
    for (const side of [-1, 1]) {
      const dx = direction * side * 4, edge = y + side * radius;
      ctx.moveTo(x - dx, edge - 3); ctx.lineTo(x + dx, edge); ctx.lineTo(x - dx, edge + 3);
    }
    ctx.stroke(); ctx.restore();
  }
  const PURCHASE_LIMIT = 8;
  const purchaseLimitMessage = kind => `Purchase limit: ${PURCHASE_LIMIT} ${glyphs[kind][0].toLowerCase()} modules per ship.`;
  const purchaseLimitNote = `${PURCHASE_LIMIT}/ship buy cap · transfer/merge for more`;
  const purchaseLimit = (ship, kind) => (ship?.modules[kind] || 0) >= PURCHASE_LIMIT ? purchaseLimitMessage(kind) : "";
  function fleetEdit(input, action, makeShip) {
    if (!["add", "move", "refund", "remove", "merge", "count"].includes(action.kind)) throw new Error("Invalid assembly action.");
    if (["move", "refund", "remove", "merge"].includes(action.kind) && !action.source) throw new Error("Select a source ship.");
    if (action.kind === "add" && action.source) throw new Error("A purchase cannot remove a module.");
    if (action.kind === "merge" && !action.target) throw new Error("Choose a ship to merge into.");
    if (["refund", "remove"].includes(action.kind) && action.target) throw new Error("A refund cannot have a destination.");
    const ships = clone(input), sourceId = action.kind === "count" ? action.target : action.source;
    const source = ships.find(s => s.id === sourceId);
    let target = ships.find(s => s.id === action.target);
    const systems = s => s.orders || s.systems;
    const count = s => Object.entries(s.modules).reduce((n, [k, v]) => n + (k === "hull" ? 0 : v), 0);
    if (action.source && !source) throw new Error("The source ship no longer exists.");
    if (action.target && !target) throw new Error("The destination ship no longer exists.");
    if (source && source === target && action.kind !== "count") return { ships, selectedId: target.id };
    if (!target && action.kind !== "refund" && action.kind !== "remove") {
      target = makeShip(ships, source); ships.push(target);
    }
    function repair(ship) {
      const o = systems(ship), sh = o?.shield;
      if (!sh?.strategy?.startsWith("sync-")) return;
      if (!ship.modules[sh.syncSystem]) { sh.strategy = "steady"; sh.syncGroupId = null; return; }
      if (sh.syncSystem !== "laser") {
        const groups = o[sh.syncSystem]?.groups;
        if (!groups) sh.syncGroupId = `${sh.syncSystem}-all`;
        else if (!groups.some(g => g.id === sh.syncGroupId)) sh.syncGroupId = groups[0].id;
      }
    }
    function baseGroup(ship, type, order) {
      const base = clone(order); delete base.groups;
      return { ...base, schedule: base.schedule || { period: 2, duty: type === "sensor" ? .85 : 1, phase: 0 },
        ...(type === "sensor" ? { policy: base.policy || (ship.modules.warhead ? "pursuit" : "coverage"), focusWidth: Math.min(base.width, base.focusWidth || .7) } : {}),
        id: `${type}-all`, name: `All ${type}s` };
    }
    function move(type, index, from = source, to = target) {
      if (!["drive", "sensor", "laser", "shield", "deceiver", "warhead", "capture", "quantum-endpoint"].includes(type) ||
        !Number.isInteger(index) || index < 1) throw new Error("Invalid module.");
      const srcOrder = from && systems(from)?.[type], dstOrder = to && systems(to)?.[type];
      const sourceId = from && `${from.id}:${type}-${index}`;
      const assignment = srcOrder?.groups?.find(g => g.moduleIds.includes(sourceId));
      const mission = assignment && clone(assignment);
      if (mission?.effect === "jam" && mission.signalTargetId === from.id) mission.signalTargetId = "self";
      if (from) {
        if (index > (from.modules[type] || 0)) throw new Error("Module no longer exists.");
        from.modules[type]--;
        if (srcOrder?.groups) {
          for (const g of srcOrder.groups) g.moduleIds = g.moduleIds.filter(id => id !== sourceId).map(id => {
            const i = Number(id.slice(`${from.id}:${type}-`.length));
            return i > index ? `${from.id}:${type}-${i - 1}` : id;
          });
          srcOrder.groups = srcOrder.groups.filter(g => g.moduleIds.length);
          if (!srcOrder.groups.length) delete srcOrder.groups;
        }
        repair(from);
      }
      if (!to) return;
      const n = to.modules[type] || 0, limit = !from && purchaseLimit(to, type);
      if (limit) throw new Error(limit);
      to.modules[type] = n + 1;
      const id = `${to.id}:${type}-${n + 1}`;
      if (dstOrder && (dstOrder.groups || mission)) {
        if (!dstOrder.groups) {
          dstOrder.groups = n ? [{ ...baseGroup(to, type, dstOrder), moduleIds: Array.from({ length: n }, (_, i) => `${to.id}:${type}-${i + 1}`) }] : [];
        }
        if (mission) {
          let i = 1; while (dstOrder.groups.some(g => g.id === `${type}-moved-${i}`)) i++;
          dstOrder.groups.push({ ...mission, id: `${type}-moved-${i}`, moduleIds: [id] });
        } else if (dstOrder.groups.length) dstOrder.groups[0].moduleIds.push(id);
        else dstOrder.groups.push({ ...baseGroup(to, type, dstOrder), moduleIds: [id] });
      }
      repair(to);
    }
    if (action.kind === "remove") {
      if (!source) throw new Error("Select a ship to remove.");
      if (ships.some(s => s.carrierId === source.id)) throw new Error("Move or remove mounted reserves before removing their carrier.");
      source.modules = {};
    } else if (action.kind === "merge") {
      if (!source || !target || source.carrierId || target.carrierId) throw new Error("Merge independent ships; unpack mounted reserves first.");
      for (const [type, n] of Object.entries(source.modules)) if (type !== "hull") for (let i = n; i > 0; i--) move(type, i);
    } else if (action.kind === "count") {
      const current = source?.modules[action.type] || 0, next = action.count;
      if (!source || !Number.isInteger(next) || next < 0 || next > Math.max(PURCHASE_LIMIT, current))
        throw new Error("Choose an integer within the kit count limits.");
      for (let i = current; i > next; i--) move(action.type, i, source, null);
      for (let i = current; i < next; i++) move(action.type, 1, null, source);
      if (!count(source)) target = null;
    } else move(action.type, action.index || 1);
    if (source && !count(source)) {
      if (ships.some(s => s.carrierId === source.id) && (!target || target.carrierId)) throw new Error("A carrier's reserves need an independent destination.");
      if (source.objective && target?.carrierId) throw new Error("An objective cannot become a mounted reserve.");
      if (target && source.objective) target.objective = true;
      ships.splice(ships.indexOf(source), 1);
      for (const ship of ships) {
        if (ship.carrierId === source.id) ship.carrierId = target.id;
        const o = systems(ship);
        for (const part of Object.values(o || {})) for (const g of [part, ...(part.groups || [])]) {
          if (g.targetId === source.id) { g.targetId = target?.id || null; if (!g.targetId && g.mode === "track") g.mode = "fixed"; }
          if (g.signalTargetId === source.id) g.signalTargetId = target?.id || "self";
        }
      }
    }
    return { ships, selectedId: target?.id || (source && ships.includes(source) ? source.id : ships[0]?.id || null) };
  }
  function latestFrame(update) {
    let frame = 0, latest;
    return {
      move(event) {
        latest = event;
        if (!frame) frame = requestAnimationFrame(() => { frame = 0; const event = latest; latest = null; update(event); });
      },
      cancel() { cancelAnimationFrame(frame); frame = 0; latest = null; },
    };
  }
  function moduleGesture(element, handlers) {
      let drag = null;
      const motion = latestFrame(event => handlers.move?.(event));
      element.addEventListener("pointerdown", event => {
        const bubble = event.target.closest("[data-module-id]");
        if (drag || !bubble || bubble.disabled || event.button !== 0) return;
        drag = { pointer: event.pointerId, bubble, id: bubble.dataset.moduleId, x: event.clientX, y: event.clientY, moved: false };
        bubble.setPointerCapture(event.pointerId);
      });
      element.addEventListener("pointermove", event => {
        if (drag?.pointer !== event.pointerId) return;
        if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > 6) {
          drag.moved = true; handlers.pick(drag.id);
        }
        if (drag.moved) motion.move(event);
      });
      element.addEventListener("pointerup", event => {
        if (drag?.pointer !== event.pointerId) return;
        const { moved, id } = drag;
        drag = null;
        motion.cancel();
        if (moved) handlers.drop(event); else handlers.select(id);
      });
      function cancel() {
        const active = drag;
        drag = null;
        motion.cancel();
        if (active?.bubble.hasPointerCapture(active.pointer)) active.bubble.releasePointerCapture(active.pointer);
        handlers.cancel();
      }
      for (const type of ["pointercancel", "lostpointercapture"])
        element.addEventListener(type, event => { if (drag?.pointer === event.pointerId) cancel(); });
      element.addEventListener("keydown", event => {
        const bubble = event.target.closest("[data-module-id]");
        if (event.code === "Space" && bubble && !bubble.disabled) { event.preventDefault(); handlers.pick(bubble.dataset.moduleId); }
        if (event.key === "Enter") { event.preventDefault(); handlers.drop(event); }
        if (event.key === "Escape") { event.preventDefault(); cancel(); }
      });
    }
  function crossesSurface(a, b, bodies, layer) {
    if (layer !== 0) return false;
    return bodies.some(body => {
      const dx = b.x - a.x, dy = b.y - a.y;
      const u = Math.max(0, Math.min(1, ((body.x - a.x) * dx + (body.y - a.y) * dy) / Math.max(1, dx * dx + dy * dy)));
      return Math.hypot(a.x + dx * u - body.x, a.y + dy * u - body.y) <= body.radius;
    });
  }
  // Three bounded public seeds, not the limits of the legal deployment arc; only engine preview verifies a guided route.
  function arrivalCandidates(view, bodyId, objective) {
    const body = view.bodies.find(b => b.id === bodyId), arrival = view.arrival, results = [];
    if (!body || body.kind === "star") return [];
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    const first = view.gateways.filter(g => g.layer === arrival.layer && g.toLayer === arrival.layer - 1);
    const last = view.gateways.filter(g => g.layer === 1 && g.toLayer === 0);
    for (const delta of [-.28, 0, .28]) for (const speed of [...new Set([120, 240, arrival.maxSpeed])].filter(s => s > 0 && s <= arrival.maxSpeed)) for (const gate of first) {
      const entryBearing = arrival.bearing + delta;
      const entry = { x: arrival.radius * Math.cos(entryBearing), y: arrival.radius * Math.sin(entryBearing) };
      const heading = Math.atan2(gate.y - entry.y, gate.x - entry.x);
      if (Math.cos(heading - entryBearing) > 1e-12) continue;
      const exit = view.gateways.find(g => g.id === gate.id && g.layer === 1);
      if (!exit) continue;
      for (const lower of last) {
        const lowExit = view.gateways.find(g => g.id === lower.id && g.layer === 0);
        if (!lowExit) continue;
        const orbit = { x: body.x + body.radius + 80, y: body.y };
        if (crossesSurface(lowExit, orbit, view.bodies.filter(b => b.id !== body.id), 0)) continue;
        const distances = [Math.hypot(gate.x - entry.x, gate.y - entry.y), Math.hypot(lower.x - exit.x, lower.y - exit.y), Math.hypot(orbit.x - lowExit.x, orbit.y - lowExit.y)];
        const time = distances.reduce((a, n) => a + n, 0) / speed;
        const turn = Math.abs(wrap(Math.atan2(lower.y - exit.y, lower.x - exit.x) - heading));
        const deltaV = speed * (2 + 2 * Math.sin(turn / 2));
        const quiet = deltaV * (1 + Math.max(0, Math.cos(Math.atan2(lower.y, lower.x) - arrival.bearing - Math.PI)));
        const score = objective === "time" ? time : objective === "dv" ? deltaV + time / 10000 : quiet + time / 20000;
        results.push({ entryBearing, heading, speed, score, time, deltaV, quiet,
          flight: { mode: "sequence", legs: [
            { mode: "translate", nodeId: gate.id, toLayer: 1, timeout: 21600 },
            { mode: "translate", nodeId: lower.id, toLayer: 0, timeout: 21600 },
            { mode: "orbit", bodyId, altitude: 80, direction: 1, timeout: 21600 },
          ] }, entry, gate, lower, lowExit });
      }
    }
    return results.sort((a, b) => a.score - b.score).filter((c, i, all) =>
      all.findIndex(other => other.flight.legs[0].nodeId === c.flight.legs[0].nodeId && other.flight.legs[1].nodeId === c.flight.legs[1].nodeId) === i).slice(0, 3);
  }
  // Serialize world-space group vectors; schematic cluster positions never cross this boundary.
  function deploymentPlan(plan, arrival) {
    const fail = message => ({ plan: null, prototype: false, invalid: true, message: `Cannot deploy. ${message}` });
    if (!plan.ships?.length) return fail("Add a ship to the fleet.");
    if (plan.arrivalGroups === undefined) return { plan: clone(plan), prototype: false, invalid: false, message: "" };
    const groups = plan.arrivalGroups;
    if (!Array.isArray(groups) || !groups.length || groups.some(g => !g || typeof g.id !== "string" || !/^[a-zA-Z0-9_-]{1,40}$/.test(g.id)))
      return fail("Provide nonempty arrival groups with unique IDs, then assign every ship to one group.");
    const ids = groups.map(g => g.id);
    if (new Set(ids).size !== ids.length || plan.ships.some(s => !ids.includes(s.arrivalGroup)))
      return fail("Every ship needs exactly one known arrival group. Assign it to a unique group ID.");
    if (groups.some(g => !plan.ships.some(s => s.arrivalGroup === g.id)))
      return fail("Remove empty arrival groups or assign ships to them.");
    const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    const phase = arrival.placement?.phase;
    for (const g of groups) if (![g.entryBearing, g.heading, g.speed].every(Number.isFinite) ||
      Math.abs(g.entryBearing) > 1e9 || Math.abs(g.heading) > 1e9 || g.speed < 0 || g.speed > arrival.maxSpeed ||
      !phase && Math.abs(wrap(g.entryBearing - arrival.bearing)) > (arrival.halfWidth ?? Math.PI / 4) + 1e-9)
      return fail(phase ? `${g.id}: enter a finite group phase.` :
        `${g.id}: choose finite angles inside your public deployment arc and speed 0–${arrival.maxSpeed} km/s.`);
    for (const g of groups) if (!phase && g.speed > 0 && Math.cos(g.heading - g.entryBearing) > 1e-12)
      return fail(`${g.id}: outbound velocity rejected. Turn the arrow inward or tangential, or choose zero speed.`);
    const result = clone(plan);
    delete result.bearing; delete result.heading; delete result.speed;
    return { prototype: false, invalid: false, message: "", plan: result };
  }
  // Rated launch acceleration (km/s²) of a module bundle under the published module physics.
  function ratedAcceleration(modules, physics) {
    return kitStats(modules, physics).acceleration;
  }
  function kitStats(modules, physics, costs) {
    let mass = physics?.hull?.mass || 0, cost = 0, count = 0;
    for (const [type, n] of Object.entries(modules)) {
      count += n; mass += (physics?.[type]?.mass || 0) * n; cost += (costs?.[type] || 0) * n;
    }
    return { count, mass, acceleration: !physics?.drive ? null : mass > 0 ? (modules.drive || 0) * physics.drive.maxForce / mass : 0, cost };
  }
  const moduleOrder = ["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead", "quantum"];
  const moduleKinds = kinds => [...moduleOrder.filter(k => kinds.includes(k)), ...kinds.filter(k => !moduleOrder.includes(k) && glyphs[k])];
  const points = (count, format = String) => `${format(count)} ${count === 1 ? "pt" : "pts"}`;
  const budgetReadout = (spent, budget) => `${spent} / ${points(budget)} · ${Math.abs(budget - spent)} ${spent > budget ? "over" : "left"}`;
  const kitNumber = n => Number.isInteger(n) ? String(n) : n.toFixed(2);
  function kitDeltaTip(type, modules, physics, costs, emergency = () => "", unit = "km/s²") {
    const after = kitStats({ ...modules, [type]: (modules[type] || 0) + 1 }, physics, costs);
    return after.acceleration === null ? "" : ` · +1 ${type} → ${after.acceleration.toFixed(2)} ${unit}${emergency(after.acceleration)}`;
  }
  function kitReadout({ mass, acceleration, cost }, format = kitNumber, { ordinary = false, unit = "km/s²" } = {}) {
    const bandLabel = acceleration === 0 ? "No thrust" : acceleration < .64 ? "Low thrust" : "High thrust";
    const warning = ordinary && acceleration !== null && (acceleration < .64 || acceleration > .68) ?
      `<small class="kit-band" data-tip="Ordinary armed/cargo target: 0.64–0.68 ${unit}">${bandLabel} · 0.64–0.68 ${unit}</small>` : "";
    return `<div class="kit-metrics"><span><small>Mass</small><output>${format(mass)}</output></span>
      <span><small>Rated acceleration</small><output>${acceleration === null ? "—" : `${format(acceleration)} ${unit}`}</output></span>
      <span><small>Cost</small><output>${points(cost, format)}</output></span></div>${warning}`;
  }
  function kitStepper(kind, field, minusAttrs, plusAttrs, reasons = []) {
    const name = glyphs[kind][0];
    return `<div class="kit-stepper"><span>${escape(name)} count</span>${field}${[[minusAttrs, "minus", "Remove"], [plusAttrs, "plus", "Add"]].map(([attrs, glyph, action], index) => {
      const reason = escape(reasons[index] || "");
      return `<button type="button" class="icon-button" aria-label="${action} one ${kind}" data-kit-step-reason="${reason}" data-tip="${reason || `${action} one ${kind}`}" data-tip-anchor=".kit-stepper" data-tip-placement="side" data-tip-avoid=".expanded .cluster-modules,#selection" ${reason ? `aria-disabled="true" aria-description="${reason}"` : ""} ${attrs}>${icon(glyph)}</button>`;
    }).join("")}<small class="kit-count-error field-error" hidden></small></div>`;
  }
  const kitCountBound = (limit, other) => `${limit} modules per ship; ${other} used by other kinds`;
  const kitCountRange = (kind, max, limit, other) =>
    `Enter 0–${max} ${modulePlural(kind)}${limit ? ` (${kitCountBound(limit, other)})` : ""}.`;
  function kitCountEdit(input, kind, { limit, other } = {}) {
    const invalid = !input.checkValidity() || !Number.isInteger(input.valueAsNumber);
    const max = Number(input.max), unit = glyphs[kind][0].toLowerCase();
    const purchase = limit ? "" : max > PURCHASE_LIMIT ? ` Purchases stop at ${PURCHASE_LIMIT}; add more by transfer or merge.` :
      max === PURCHASE_LIMIT && input.valueAsNumber > max ? ` ${purchaseLimitMessage(kind)}` : "";
    return { value: input.value, invalid, message: invalid ? `${kitCountRange(kind, max, limit, other)}${purchase}` :
      `Finish editing ${unit} count with Enter.` };
  }
  function modulePlural(kind) {
    const name = glyphs[kind][0].toLowerCase();
    return name.endsWith("s") ? name : `${name}s`;
  }
  const cancelledCountEdit = (kind, name) => `${glyphs[kind][0]} count edit cancelled: no ${modulePlural(kind)} left on ${name}.`;
  const undoShortcut = (redo = false) => /Mac/i.test(navigator.platform) ? redo ? "⌘⇧Z" : "⌘Z" : redo ? "Ctrl+Shift+Z" : "Ctrl+Z";
  function assemblyEditLabel(action, ships, result) {
    const name = id => ships.find(s => s.id === id)?.name;
    const source = name(action.source), target = name(action.target) || result.ships.find(s => s.id === result.selectedId)?.name,
      module = glyphs[action.type]?.[0];
    if (action.kind === "count") return `${target}: ${module.toLowerCase()} count set to ${action.count}.`;
    if (action.kind === "merge") return `${source} merged into ${target}.`;
    if (action.kind === "remove") return `${source} disbanded and refunded.`;
    if (action.kind === "refund") return `${module} refunded from ${source}.`;
    return `${module} ${action.kind === "add" ? "added" : "moved"} to ${target}.`;
  }
  function assemblyHistoryNotice(action, history, entry) {
    if (!entry) return `Nothing to ${action}.`;
    const undo = action === "undo", next = undo ? history.canRedo && "redo" : history.canUndo && "undo";
    return `${undo ? "Undid" : "Redid"}: ${entry.label}${next ? ` ${undoShortcut(undo)} to ${next}.` : ""}`;
  }
    function strikeEditor() {
      const pane = document.createElement("section");
      pane.className = "pattern-callout strike-editor";
      pane.dataset.hudObstacle = "";
      pane.setAttribute("popover", "manual");
      pane.setAttribute("aria-label", "Strike plan");
      pane.innerHTML = `
        <header><strong>Strike plan <span data-strike="count"></span></strong>
          <label class="strike-overlay"><input data-strike="overlay" type="checkbox" aria-label="Strike geometry overlay" checked> Overlay</label>
          <button type="button" class="icon-button" data-strike="close" aria-label="Close strike plan">${icon("close")}</button></header>
        <div class="strike-row">
          <label>Target <select data-strike="target"></select></label>
          <button type="button" data-strike="pick" aria-pressed="false">Pick on map</button>
        </div>
        <div class="strike-row" data-strike="pointFields" hidden>
          <label>Altitude (km) <input data-strike="altitude" type="number" min="0" max="100000" step="1" value="10"></label>
          <label>Bearing (°) <input data-strike="bearing" type="number" min="-180" max="180" step="1" value="0"></label>
        </div>
        <label data-strike="pointOption" hidden><input data-strike="bodyPoint" type="checkbox"> Surface-relative point</label>
        <div class="strike-row">
          <label>Arrival clock (s) <input data-strike="arrival" type="number" step=".05"></label>
          <label>Window ±s <input data-strike="window" type="number" min="0" max="600" step="1" value="10"></label>
          <label data-strike="radiusLabel">Gate (km) <input data-strike="radius" type="number" min=".01" max="100000" step="any" value="1000"></label>
        </div>
        <div class="strike-row" data-strike="coverage" hidden>
          <button type="button" data-strike="continueOther">Continue other hulls</button>
        </div>
        <div class="strike-row strike-actions">
          <button type="button" data-strike="prepare">Preview strike</button>
          <button type="button" data-strike="stage">Stage strike</button><button type="button" data-strike="unstage" hidden>Unstage</button>
        </div>
        <output data-strike="status" role="status"></output>
        <ul class="strike-review" data-strike="review" aria-label="Hull forecast outcomes" hidden></ul>
        <button type="button" data-strike="advancedToggle" aria-expanded="false" class="strike-advanced-toggle">Advanced slots</button>
        <div data-strike="advanced" hidden>
        <div class="strike-row">
          <label>Slot <select data-strike="slot"></select></label>
          <label>Role <select data-strike="role"><option>feint</option><option>jam-cover</option><option>cold-striker</option><option>escort</option></select></label>
          <label>Offset (s) <input data-strike="offset" type="number" min="-3600" max="3600" step=".05"></label>
          <button type="button" class="icon-button" data-strike="omit" aria-label="Omit selected slot">${icon("close")}</button>
        </div>
        <div class="strike-row">
          <label>Axis (°) <input data-strike="axis" type="number" min="-180" max="180" step="any"></label>
          <label>Sector ±° <input data-strike="sector" type="number" min=".1" max="180" step="1"></label>
          <label>Timed mark <select data-strike="mark"><option value="sector-gate">Sector gate</option><option value="objective-pass">Objective pass</option></select></label>
        </div>
        <details><summary>Posture and terminal flight</summary>
          <div class="strike-row">
            <label>Baseline <select data-strike="baseline"></select></label>
            <label>Transition <select data-strike="transition"><option value="">None</option><option value="at-offset">At offset</option><option value="on-local-range">On local range</option></select></label>
            <label data-strike="transitionPresetLabel" hidden>Change to <select data-strike="transitionPreset"></select></label>
          </div>
          <div class="strike-row" data-strike="onceFields" hidden>
            <label data-strike="onceOffsetLabel">Offset (s) <input data-strike="onceOffset" type="number" min="-3600" max="3600" step=".05"></label>
            <label data-strike="onceRangeLabel">Range (km) <input data-strike="onceRange" type="number" min=".01" max="100000" value="100"></label>
            <label data-strike="onceAgeLabel">Max age (s) <input data-strike="onceAge" type="number" min="0" max="180" value="30"></label>
          </div>
          <div class="strike-row" data-strike="terminalFields" hidden>
            <label><input data-strike="terminal" type="checkbox"> Terminal strike</label>
            <label>Timeout (s) <input data-strike="timeout" type="number" min=".05" max="3600" step=".05" value="180"></label>
          </div>
          <label data-strike="missLabel" hidden>Max miss (km) <input data-strike="miss" type="number" min=".01" max="100" step=".01"></label>
          <div class="strike-row">
            <label>Surface consent <select data-strike="impactBody"></select></label>
            <label data-strike="impactLegLabel" hidden>Leg <select data-strike="impactLeg"></select></label>
          </div>
        </details>
        <button type="button" data-strike="solve">Preview slot</button>
        <div class="strike-row">
          <label>Formation role <select data-strike="formationRole"></select></label>
          <button type="button" data-strike="applyRole">Stage role</button>
        </div></div>
        <div class="strike-row" data-strike="standing" hidden>
          <label>Standing slot <select data-strike="activeSlot"></select></label>
          <label>Exit <select data-strike="abortExit"><option value="end-role-coast">Coast</option>
            <option value="replacement-draft">Use drafted flight</option></select></label>
          <button type="button" data-strike="abort">Stage abort</button>
        </div>`;
      for (const select of pane.querySelectorAll("select")) select.dataset.native = "";
      return { pane, fields: Object.fromEntries([...pane.querySelectorAll("[data-strike]")].map(el => [el.dataset.strike, el])) };
    }
    function strikeGeometry(ctx, center, gate, axis, radius, label, colors, standing = false, bearings = null) {
      ctx.save(); ctx.strokeStyle = colors.amber; ctx.lineWidth = 1;
      if (!standing) ctx.setLineDash([5, 5]);
      ctx.beginPath(); ctx.arc(center.x, center.y, Math.max(2, radius), 0, Math.PI * 2); ctx.stroke();
      if (bearings) {
        ctx.setLineDash([]);
        for (const point of bearings) {
          const dx = point.x - center.x, dy = point.y - center.y, factor = 1 + 10 / Math.max(radius, 1);
          ctx.beginPath(); ctx.moveTo(point.x, point.y);
          ctx.lineTo(center.x + dx * factor, center.y + dy * factor); ctx.stroke();
        }
        ctx.restore(); return;
      }
      ctx.beginPath(); ctx.moveTo(center.x, center.y); ctx.lineTo(axis.x, axis.y); ctx.stroke();
      ctx.setLineDash([]);
      for (const p of [gate, axis]) {
        ctx.beginPath(); ctx.moveTo(p.x, p.y - 5); ctx.lineTo(p.x + 5, p.y);
        ctx.lineTo(p.x, p.y + 5); ctx.lineTo(p.x - 5, p.y); ctx.closePath(); ctx.stroke();
      }
      label(gate, "GATE", colors.amber, 10, true); label(axis, "AXIS", colors.amber, 10, true);
      ctx.restore();
    }
  function assemblyHistory(limit = 20) {
    const undo = [], redo = [];
    function traverse(from, to, current) {
      if (!from.length) return null;
      const entry = from.pop();
      to.push({ ...entry, snapshot: current() });
      return entry;
    }
    return {
      get canUndo() { return !!undo.length; },
      get canRedo() { return !!redo.length; },
      record(snapshot, label, replacement = false) {
        undo.push({ snapshot, label, replacement });
        if (undo.length > limit) undo.shift();
        redo.length = 0;
      },
      undo: current => traverse(undo, redo, current),
      redo: current => traverse(redo, undo, current),
      clear() { undo.length = redo.length = 0; },
    };
  }
  function countIssueAction(button, issues) {
    const first = issues[0];
    button.hidden = !first;
    button.onclick = first ? first.editor : null;
    if (!first) return;
    button.textContent = issues.length === 1 ? "Fix count" : `Fix counts (${issues.length})`;
    button.setAttribute("aria-label", `${button.textContent}: ${glyphs[first.kind][0]} for ${first.subject}`);
    button.dataset.tip = issues.map(issue => issue.reason).join("\n");
  }
  function countCommitFocus(field, reverse, previous) {
    const next = field?.closest(".kit-stepper")?.querySelector("button:not([aria-disabled=true])");
    (reverse ? previous || field : next || field)?.focus({ preventScroll: true });
  }
  function kitPurchaseNote(id, count) {
    return `<small id="${id}" class="kit-purchase-note"${count > PURCHASE_LIMIT ? "" : " hidden"}>${purchaseLimitNote}</small>`;
  }
  function describeKitCount(input) {
    const stepper = input.closest(".kit-stepper"), note = stepper.nextElementSibling;
    const ids = [input.getAttribute("aria-invalid") === "true" && `${input.id}-error`,
      note?.matches(".kit-purchase-note:not([hidden])") && note.id].filter(Boolean);
    if (ids.length) input.setAttribute("aria-describedby", ids.join(" "));
    else input.removeAttribute("aria-describedby");
  }
  function showKitCountEdit(input, edit) {
    const stepper = input.closest(".kit-stepper"), error = stepper.querySelector(".kit-count-error");
    const note = stepper.nextElementSibling;
    if (input.hasAttribute("data-kit-count") && note?.matches(".kit-purchase-note")) note.hidden = !!edit?.invalid;
    error.id = `${input.id}-error`;
    error.textContent = edit?.invalid ? edit.message : "";
    error.hidden = !error.textContent;
    if (edit?.invalid) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    describeKitCount(input);
    for (const button of stepper.querySelectorAll("[data-kit-step-reason]")) {
      const reason = edit?.invalid ? "Correct the count or press Escape in the count field." :
        edit?.message || button.dataset.kitStepReason;
      controlAvailability(button, reason ? [reason] : []);
      button.dataset.tip = reason || button.getAttribute("aria-label");
    }
  }
  function moduleTransfer(root, { eligible, commit, announce }) {
    let pointer, picked, ghost, suppress = false;
    const sources = "[data-module-source]", destinations = "[data-module-destination]";
    const targets = () => [...root.querySelectorAll(destinations)].filter(t => eligible(picked, t));
    function highlight(target) {
      for (const t of root.querySelectorAll(destinations)) t.classList.toggle("drop-target", t === target);
    }
    function cancel() {
      picked?.removeAttribute("aria-pressed"); picked = null;
      const id = pointer?.id; pointer = null;
      if (id !== undefined && root.hasPointerCapture(id)) root.releasePointerCapture(id);
      ghost?.remove(); ghost = null;
      root.classList.remove("carrying"); highlight(null);
    }
    function pick(source) {
      picked = source; source.setAttribute("aria-pressed", "true");
      root.classList.add("carrying");
      announce?.(`${source.getAttribute("aria-label")} picked up. Tab or arrows to a target; Enter drops; Escape cancels.`);
    }
    function drop(target) {
      const source = picked, accepted = target && eligible(source, target);
      cancel();
      if (accepted) commit(source, target);
    }
    root.addEventListener("pointerdown", e => {
      const source = e.target.closest(sources);
      if (!source || e.button !== 0 || !e.isPrimary || source.getAttribute("aria-disabled") === "true") return;
      cancel(); pointer = { id: e.pointerId, source, x: e.clientX, y: e.clientY };
    });
    const targetAt = e => document.elementFromPoint(e.clientX, e.clientY)?.closest(destinations);
    window.addEventListener("pointermove", e => {
      if (pointer?.id !== e.pointerId) return;
      if (!ghost && Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) < 7) return;
      if (!ghost) {
        root.setPointerCapture(e.pointerId);
        pick(pointer.source); ghost = makeModuleGhost(picked.dataset.kind);
      }
      ghost.style.left = `${e.clientX}px`; ghost.style.top = `${e.clientY}px`;
      const target = targetAt(e);
      highlight(target && root.contains(target) && eligible(picked, target) ? target : null);
    });
    window.addEventListener("pointerup", e => {
      if (pointer?.id !== e.pointerId) return;
      if (!ghost) { cancel(); return; }
      const target = targetAt(e);
      suppress = true; setTimeout(() => { suppress = false; }, 0);
      drop(root.contains(target) ? target : null);
    });
    for (const event of ["pointercancel", "lostpointercapture"]) root.addEventListener(event, e => {
      if (pointer?.id === e.pointerId) cancel();
    });
    window.addEventListener("blur", cancel);
    root.addEventListener("click", e => {
      if (suppress) { e.preventDefault(); e.stopPropagation(); return; }
      const target = e.target.closest(destinations);
      if (target && picked) { e.preventDefault(); e.stopPropagation(); drop(target); }
    }, true);
    root.addEventListener("keydown", e => {
      const source = e.target.closest(sources);
      if (e.key === " " && source && !picked && source.getAttribute("aria-disabled") !== "true") {
        e.preventDefault(); e.stopPropagation(); pick(source); return;
      }
      if (!picked) return;
      if (e.key === "Escape") {
        e.preventDefault(); e.stopPropagation(); const original = picked; cancel(); original.focus(); announce?.("Module move cancelled.");
      } else if (e.key === "Enter") {
        const target = e.target.closest(destinations);
        e.preventDefault(); e.stopPropagation(); if (target) drop(target);
      } else if (["Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault(); e.stopPropagation();
        const target = nextModuleTarget(targets(), e.target, e.key, e.shiftKey);
        target?.focus({ preventScroll: true }); highlight(target);
      }
    });
    return { cancel };
  }
  function fleetEditor(root, options) {
    let model, drag = null, ghost = null, picked = null, suppressClick = false, inventoryKey, boxClick;
    const spatial = !!options.spatial, live = !!options.live, rail = !!options.rail, positions = new Map();
    const unit = options.accelerationUnit || "km/s²";
    let activeKit;
    const countEdits = new Map(), countKey = (ship, kind) => `${ship}:${kind}`;
    const pickupStatus = document.createElement("span");
    pickupStatus.className = "sr-only"; pickupStatus.setAttribute("role", "status");
    if (!live) pickupStatus.dataset.pickupStatus = "";
    root.after(pickupStatus);
    let expanded = null, pinned = null, closeTimer, openTimer, inventoryClearance = [];
    const shipButtons = () => [...root.querySelectorAll("[data-vessel]")];
    const shipButton = id => shipButtons().find(b => b.dataset.vessel === id);
    const kitField = id => root.querySelector(`[data-kit-count][data-source="${CSS.escape(id)}"]`);
    function kitFeedback(ship, stats, kind, edit) {
      const readout = data => kitReadout(data, kitNumber, { ordinary: !!options.ordinary, unit });
      if (model.remaining == null) return readout(stats);
      const preview = edit && !edit.invalid;
      const after = preview ? kitStats({ ...ship.modules, [kind]: Number(edit.value) }, options.physics(), model.costs) : stats;
      const remaining = model.remaining + stats.cost - after.cost;
      const message = remaining < 0 ? `Refund ${points(-remaining)} to deploy` :
        remaining > 0 ? model.exactBudget ? `Spend ${points(remaining)} to deploy` : `${points(remaining)} left` : "Budget balanced";
      return `${readout(after)}<span class="kit-balance${remaining ? "" : " balanced"}">${preview ? "Preview · " : ""}${message}</span>`;
    }
    const announce = (text, append = false) => {
      pickupStatus.textContent = [append && pickupStatus.textContent, text].filter(Boolean).join(" ");
    };
    function openCountEdit(edit) {
      if (model.disabled) return;
      activeKit = { ship: edit.ship, kind: edit.kind };
      pinned = edit.ship;
      const before = kitField(edit.ship);
      options.select(edit.ship);
      if (before === kitField(edit.ship)) { render(model); options.countChanged?.(); }
      kitField(edit.ship)?.focus({ preventScroll: true });
    }
    const countIssues = () => [...countEdits.values()].map(edit => {
      const name = model.ships.find(s => s.id === edit.ship)?.name, kind = glyphs[edit.kind][0];
      const visible = model.selectedId === edit.ship && kitField(edit.ship)?.dataset.kind === edit.kind;
      return { subject: name, kind: edit.kind, editor: () => openCountEdit(edit),
        reason: visible ? `${name}: ${edit.message}${edit.invalid ? " Or press Escape in the count field." : ""}` :
          `Use Fix count to edit ${name}’s ${kind.toLowerCase()} count.` };
    });
    const hasCountEdit = field => field?.matches("[data-kit-count]") && root.contains(field) &&
      countEdits.has(countKey(field.dataset.source, field.dataset.kind));
    function clearCountEdits() {
      if (countEdits.size) announce("Module count edits cancelled: fleet replaced.");
      countEdits.clear(); activeKit = null;
    }
    const newShipReason = () => options.newShipReason?.() || "";
    const purchaseDestinationReason = (type, id) => id ? purchaseLimit(model.ships.find(s => s.id === id), type) : newShipReason();
    function purchaseRoute(type, selected) {
      const reason = selected ? purchaseLimit(selected, type) : newShipReason();
      if (!reason) return { tip: purchaseTip(type, model.costs[type], selected) };
      const another = model.ships.some(s => s !== selected && !purchaseLimit(s, type));
      const split = !newShipReason();
      const target = another ? `another ship${split ? " or Split" : ""}` : split ? "Split" : "";
      return { tip: target ? `${reason} Drag or press Space to add ${glyphs[type][0]} to ${target}.` : `${reason} No other purchase destination is available.`, blocked: true, disabled: !target };
    }
    function positionInventory(clearance = inventoryClearance) {
      inventoryClearance = clearance;
      const cluster = root.querySelector(".ship-cluster.expanded");
      if (!cluster) return;
      const r = cluster.querySelector("[data-vessel]").getBoundingClientRect(), panel = cluster.querySelector(".cluster-modules"),
        w = panel.offsetWidth, h = panel.offsetHeight;
      const field = root.querySelector(".assembly-field").getBoundingClientRect();
      panel.toggleAttribute("data-off-rail", r.bottom <= field.top || r.top >= field.bottom);
      if (panel.hasAttribute("data-off-rail")) return;
      const left = Math.max(r.right, field.right) + 8;
      const clamp = y => Math.max(8, Math.min(innerHeight - h - 70, y));
      const blocked = clearance.filter(q => q.left < left + w && q.right > left);
      const gap = y => Math.max(0, r.top - y - h, y - r.bottom);
      const top = [r.top, ...blocked.flatMap(q => [q.top - h - 6, q.bottom + 6])].map(clamp)
        .sort((a, b) => gap(a) - gap(b) || Math.abs(a - r.top) - Math.abs(b - r.top))
        .find(y => blocked.every(q => y + h <= q.top || y >= q.bottom));
      const next = top === undefined ? placeOverlay({ width: w, height: h, x: left, y: r.top, anchorRects: [r],
        protectedRects: clearance, obstacles: [root.querySelector(".assembly-field").getBoundingClientRect()], nearAnchor: true }) : { left, top };
      panel.style.left = `${next.left}px`; panel.style.top = `${next.top}px`;
    }
    function expand(id) {
      if (!rail) return;
      const editing = document.activeElement;
      if (!drag && root.contains(editing) && (editing.matches(".cluster-rename") || picked && editing.matches(".module-bubble")))
        id = editing.closest("[data-cluster]").dataset.cluster;
      clearTimeout(closeTimer); expanded = id;
      root.querySelectorAll("[data-cluster]").forEach(el => {
        const open = el.dataset.cluster === id, token = el.querySelector("[data-vessel]");
        el.classList.toggle("expanded", open); token.setAttribute("aria-expanded", String(open));
        const modules = [...el.querySelectorAll("[data-module]")], stop = modules.includes(document.activeElement) ? document.activeElement : modules[0];
        for (const module of modules) module.tabIndex = open && module === stop ? 0 : -1;
      });
      positionInventory();
      options.expanded?.();
    }
    function closeIntent() {
      if (!rail) return;
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        if (!drag && !picked && !root.querySelector("[data-cluster]:hover,[data-cluster]:focus-within")) expand(pinned);
      }, 250);
    }
    if (rail) {
      root.addEventListener("pointerover", e => {
        const c = e.target.closest("[data-cluster]");
        clearTimeout(openTimer);
        if (drag || picked || pinned) return;
        if (c?.dataset.cluster === expanded) expand(expanded);
        else if (c) openTimer = setTimeout(() => { if (!drag && !picked && !pinned && c.matches(":hover")) expand(c.dataset.cluster); }, 120);
      });
      root.addEventListener("pointerout", closeIntent);
      root.addEventListener("focusin", e => {
        const c = e.target.closest("[data-cluster]"), token = e.target.closest("[data-vessel]");
        if (token) shipButtons().forEach(b => { b.tabIndex = b === token ? 0 : -1; });
        if (c && !drag && !picked) expand(c.dataset.cluster);
      });
      root.addEventListener("focusout", closeIntent);
      root.addEventListener("scroll", e => { if (e.target.matches?.(".assembly-field")) positionInventory(); }, true);
    }
    const acceleration = modules => ratedAcceleration(modules, options.physics?.());
    const massOf = type => options.physics?.()?.[type]?.mass;
    function purchaseTip(type, cost, ship) {
      const mass = massOf(type);
      if (!ship && model.pickUnassigned) return `Pick up ${glyphs[type][0]} · ${points(cost)}. Click a ship to fit it, or drag it onto the ship.`;
      return `Add ${glyphs[type][0]} to ${ship?.name || "a new ship"} · ${points(cost)}${mass === undefined ? "" : ` · mass ${mass}`}${
        kitDeltaTip(type, ship?.modules || {}, options.physics?.(), model.costs, emergency, unit)}`;
    }
    // Rated is the assembly figure; emergency power (per flight leg) multiplies drive force only.
    function emergency(rated) {
      const m = options.emergencyMultiplier?.();
      return m > 1 && rated > 0 ? ` (emergency ${(rated * m).toFixed(2)})` : "";
    }
    function targets() {
      return [...shipButtons(), root.querySelector(".new-cluster"), root.querySelector("[data-refund]")].filter(b =>
        b && !b.disabled && b.getAttribute("aria-disabled") !== "true" &&
        (picked?.kind !== "merge" || b.dataset.vessel && b.dataset.vessel !== picked.source &&
          !model.ships.find(s => s.id === b.dataset.vessel)?.carrierId) &&
        (picked?.kind !== "add" || !b.hasAttribute("data-refund") && !purchaseDestinationReason(picked.type, b.dataset.vessel)));
    }
    const targetId = b => b.hasAttribute("data-refund") ? "refund" : b.dataset.vessel || null;
    function preview(action, target, point, keyboardAnchor) {
      if (live) return true;
      const cached = point && !keyboardAnchor && drag?.preview;
      if (cached && cached.target === target) {
        placePointerPreview(cached, point);
        return cached.affordable;
      }
      const spent = model.ships.reduce((n, s) => n + Object.entries(s.modules).reduce((m, [k, v]) => m + (model.costs[k] || 0) * v, 0), 0);
      const delta = action.kind === "add" ? model.costs[action.type] : target === "refund" ? -(model.costs[action.type] || 0) : 0;
      const total = spent + delta, limit = options.budget?.() ?? 75;
      const status = root.querySelector("[data-drop-preview]");
      const ship = target && target !== "refund" ? model.ships.find(s => s.id === target) : null;
      const moved = action.kind === "merge" ? model.ships.find(s => s.id === action.source)?.modules || {} : { [action.type]: 1 };
      const after = ship && ship.id !== action.source ? acceleration(Object.fromEntries(Object.keys({ ...ship.modules, ...moved })
        .map(type => [type, (ship.modules[type] || 0) + (moved[type] || 0)]))) : null;
      if (status) {
        status.textContent = `${action.kind === "merge" ? "Merge into " : ""}${ship?.name || (target === "refund" ? "Refund" : "New ship")} · ${delta >= 0 ? "+" : ""}${delta} → ${total}/${limit} pts${after === null ? "" : ` · ${after.toFixed(2)} ${unit}`}${total > limit ? " · OVER" : ""}`;
        if (keyboardAnchor && rail) {
          const chrome = options.chrome?.querySelectorAll(".instrument-heading,.fleet-doctrine-picker,.assembly-budget-warning") || [];
          const obstacles = [...chrome, ...root.querySelectorAll(".assembly-field,.module-palette,.expanded .cluster-modules")]
            .map(el => el.getBoundingClientRect());
          const protectedRects = [...inventoryClearance, ...obstacles], width = status.offsetWidth, height = status.offsetHeight;
          const y = (keyboardAnchor.top + keyboardAnchor.bottom) / 2;
          const top = Math.max(8, Math.min(innerHeight - height - 8, y - height / 2));
          const left = Math.max(keyboardAnchor.right, ...obstacles.filter(r => r.top < top + height && r.bottom > top).map(r => r.right)) + 12;
          const alongside = left + width <= innerWidth - 8 && protectedRects.every(r =>
            left >= r.right || left + width <= r.left || top >= r.bottom || top + height <= r.top);
          const position = alongside ? { left, top } : placeOverlay({ width, height, x: keyboardAnchor.right, y,
            anchorRects: [keyboardAnchor], protectedRects, nearAnchor: true });
          status.style.left = `${position.left}px`;
          status.style.top = `${position.top}px`;
        } else if (point) {
          const fitted = { status, target, width: status.offsetWidth, height: status.offsetHeight, affordable: total <= limit };
          if (drag) drag.preview = fitted;
          placePointerPreview(fitted, point);
        }
        status.classList.toggle("budgetBad", total > limit);
      }
      return total <= limit;
    }
    function placePointerPreview({ status, width, height }, point) {
      status.style.left = `${Math.max(8, Math.min(innerWidth - width - 8, point.clientX + 16))}px`;
      status.style.top = `${Math.max(8, Math.min(innerHeight - height - 8, point.clientY + 18))}px`;
    }
    function targetAt(el) {
      if (!el || !root.contains(el)) return options.emptyDrop?.(el) ? null : undefined;
      if (el.closest("[data-refund]")) return "refund";
      const cluster = el.closest("[data-cluster]");
      if (cluster) return cluster.dataset.cluster;
      return el.closest("[data-new-ship]") ? null : undefined;
    }
    let bundleSource, bundleDrag, bundle = new Set();
    function paintBundle() {
      if (!live) return;
      for (const chip of root.querySelectorAll("[data-physical-id]"))
        chip.setAttribute("aria-pressed", String(bundle.has(chip.dataset.physicalId) || chip.hasAttribute("data-picked-up")));
    }
    function toggleBundle(button) {
      if (bundleSource !== button.dataset.source) { bundle.clear(); bundleSource = button.dataset.source; }
      const id = button.dataset.physicalId;
      if (bundle.has(id)) bundle.delete(id); else bundle.add(id);
      paintBundle();
      pickupStatus.textContent = `${bundle.size} modules selected. Space to pick up or drag a selected module.`;
    }
    function pickupAction(button) {
      const { vessel, palette, module, source, index, physicalId } = button.dataset;
      const ids = live && bundle.has(physicalId) ? [...bundle] : physicalId ? [physicalId] : null;
      return { kind: vessel ? "merge" : palette ? "add" : "move", type: module || palette, source: vessel || source,
        index: Number(index || 1), ...(ids && { moduleIds: ids }) };
    }
    function submit(action, step) {
      if (model.disabled) return;
      const source = model.ships.find(s => s.id === action.source)?.name, target = model.ships.find(s => s.id === action.target)?.name;
      if (action.kind === "add") {
        const reason = purchaseDestinationReason(action.type, action.target);
        if (reason) { cancelPickup(); pickupStatus.textContent = reason; return; }
      }
      cancelPickup();
      if (live) { bundle.clear(); paintBundle(); }
      announce("");
      if (options.change(action) !== false) {
        const cancellation = pickupStatus.textContent;
        if (action.kind === "merge" && action.target) {
          pinned = action.target;
          shipButton(action.target)?.focus({ preventScroll: true });
          announce([cancellation, `${source} merged into ${target}.`, !live && `${undoShortcut()} to undo.`].filter(Boolean).join(" "));
        } else {
          const label = action.moduleIds?.length > 1 ? `${action.moduleIds.length} modules` : glyphs[action.type]?.[0];
          if (step) {
            const field = kitField(model.selectedId), button = field?.closest(".kit-stepper").querySelector(`[data-kit-step="${step}"]`);
            (button?.getAttribute("aria-disabled") === "true" || !button ? field || shipButton(model.selectedId) : button)?.focus({ preventScroll: true });
          } else if (action.kind === "refund" && rail && model.selectedId === action.source) {
            pinned = action.source;
            activeKit = { ship: action.source, kind: action.type };
            if (kitField(action.source)?.dataset.kind !== action.type) { render(model); options.countChanged?.(); }
            expand(action.source);
            (kitField(action.source) || shipButton(action.source))?.focus({ preventScroll: true });
          }
          const text = action.kind === "remove" ? `${source} disbanded and refunded.` : action.kind === "refund" ? `${label} refunded.` :
            `${label} ${action.kind === "add" ? "added" : "moved"} to ${target || "a new ship"}.`;
          announce([cancellation, text, !live && action.kind !== "add" && `${undoShortcut()} to undo.`].filter(Boolean).join(" "));
        }
      }
    }
    function cancelPickup(restore = false) {
      const source = root.querySelector("[data-picked-up]");
      picked = null;
      root.querySelector("[data-cancel-transfer]").hidden = true;
      if (source) {
        delete source.dataset.pickedUp;
        if (live && source.dataset.vessel)
          source.setAttribute("aria-pressed", String(!!model.ships.find(s => s.id === source.dataset.vessel)?.selected));
        else source.removeAttribute("aria-pressed");
      }
      root.classList.remove("carrying"); delete root.dataset.carry;
      paintBundle();
      root.querySelectorAll(".drop-target").forEach(el => el.classList.remove("drop-target"));
      const status = root.querySelector("[data-drop-preview]"); if (status) status.textContent = "";
      if (restore) { source?.focus({ preventScroll: true }); pickupStatus.textContent = "Move cancelled."; }
    }
    function destination(target) {
      if (picked.kind === "add" && target === "refund" || picked.kind === "merge" && (!target || target === "refund" || target === picked.source)) return;
      submit({ ...picked, target: target === "refund" ? null : target || null, kind: target === "refund" ? "refund" : picked.kind });
    }
    function pick(button) {
      if (button.dataset.vessel && model.ships.find(s => s.id === button.dataset.vessel)?.carrierId) {
        pickupStatus.textContent = "Unmount this reserve before merging.";
        return;
      }
      picked = pickupAction(button);
      root.classList.add("carrying"); root.dataset.carry = picked.kind;
      document.dispatchEvent(new Event("tactical-dismiss-tooltip"));
      button.dataset.pickedUp = "";
      button.setAttribute("aria-pressed", "true");
      root.querySelector("[data-cancel-transfer]").hidden = false;
      const label = model.ships.find(s => s.id === picked.source)?.name;
      pickupStatus.textContent = `${picked.kind === "merge" ? label : picked.moduleIds?.length > 1 ?
        `${picked.moduleIds.length} modules` : glyphs[picked.type]?.[0]} picked up. Tab or arrows select a destination; Enter drops; Escape cancels.`;
      if (picked.kind === "merge") shipButton(picked.source)?.focus({ preventScroll: true });
    }
    function render(next) {
      if (live && model?.selectedId !== next.selectedId) bundle.clear();
      const focus = root.contains(document.activeElement) ? { ...document.activeElement.dataset } : null;
      const scrollTop = root.querySelector(".assembly-field")?.scrollTop || 0;
      const key = JSON.stringify(next.ships.map(s => [s.id, s.modules]));
      if (key !== inventoryKey) positions.clear();
      inventoryKey = key;
      if (model?.scope !== next.scope) clearCountEdits();
      else if (countEdits.size) {
        const cancelled = [];
        for (const [key, edit] of countEdits) {
          const ship = next.ships.find(s => s.id === edit.ship);
          if (ship && (!edit.hadModule || ship.modules[edit.kind])) continue;
          countEdits.delete(key);
          cancelled.push(cancelledCountEdit(edit.kind, ship?.name || model.ships.find(s => s.id === edit.ship)?.name || edit.ship));
        }
        if (cancelled.length) announce(cancelled.join(" "));
      }
      model = next;
      if (spatial && document.activeElement?.matches(".cluster-rename") && root.contains(document.activeElement) && !next.disabled) return;
      root.classList.add("assembly"); root.classList.toggle("spatial-assembly", spatial); root.classList.toggle("ship-rail", rail);
      const selected = next.ships.find(s => s.id === next.selectedId);
      const disabled = next.disabled ? rail ? ' aria-disabled="true"' : " disabled" : "";
      const tip = text => escape(rail && next.disabled ? (next.disabledReasons || ["Unavailable for the current game state."]).join(" ") : text);
      root.innerHTML = live ? `${next.ships.map(s => `<section class="ship-cluster ${s.draft ? "regroup-draft" : ""}" data-cluster="${escape(s.id)}" title="${escape(s.description || "")}" aria-label="${escape(s.name)} modules" aria-description="${escape(s.description || "")}">
        <div class="cluster-heading"><button type="button" data-vessel="${escape(s.id)}" aria-label="Select ${escape(s.name)}" aria-pressed="${!!s.selected}" title="Click or Enter to select. Drag or press Space to pick up the hull for merging."${next.disabled || s.disabled ? " disabled" : ""}>${icon("assembly")}<span>${escape(s.name)}</span>${icon(next.disabled ? "lock" : s.draft ? "draft" : "fleet")}</button></div>
        ${s.readiness ? `<small class="regroup-readiness">${escape(s.readiness)}</small>` : ""}
        <div class="cluster-modules">${s.inventory.map((m, i) => moduleBubble(m.type, { label: `${s.name}: ${m.type} ${i + 1}${m.hp <= 0 ? " (destroyed)" : ""}`, cargo: m.cargo,
          destroyed: m.hp <= 0, damaged: m.hp > 0 && m.hp < m.maxHp,
          title: `${m.id} · HP ${m.hp}/${m.maxHp}${m.hp <= 0 ? " · DESTROYED" : ""}${m.cargo ? " · CARGO" : ""} · drag or Space to pick up`,
          attrs: `data-module="${escape(m.type)}" data-source="${escape(s.id)}" data-index="${i + 1}" data-physical-id="${escape(m.id)}"${next.disabled || s.disabled ? " disabled" : ""}` })).join("")}</div>
        ${s.link ? `<button type="button" class="regroup-link ready" data-regroup-link="${escape(s.id)}" title="${escape(s.link)}">${escape(s.link)}</button>` : ""}</section>`).join("")}
        <button type="button" class="new-cluster" data-new-ship aria-label="Split to new hull" title="Drop a module here to start a new hull at the same pose and velocity."${next.disabled ? " disabled" : ""}>${icon("separate")}<span>Split</span></button>
        <button type="button" class="icon-button" data-cancel-transfer hidden aria-label="Cancel module move">${icon("close")}</button>
        ` : `<div class="module-palette" data-hud-obstacle aria-label="Module palette">${moduleKinds(Object.keys(next.costs)).map(type => {
          const route = purchaseRoute(type, selected);
          return modulePaletteItem(type, next.costs[type], { tip: next.disabled && rail ? (next.disabledReasons || ["Unavailable for the current game state."]).join(" ") : route.tip,
            attrs: `data-palette="${type}" data-tip-anchor=".module-palette" data-tip-placement="side" data-tip-avoid=".mapTools,.map-tools,#status,.ship-rail .assembly-field,.ship-rail .expanded .cluster-modules,#fleetCard .instrument-heading,#deployment .instrument-heading"${disabled || (route.disabled ? ` aria-disabled="true" aria-description="${escape(route.tip)}"` : "")}` });
        }).join("")}
        <button type="button" data-refund data-tip="${tip("Drop a module here to refund it")}" data-tip-avoid=".module-palette,.ship-rail .assembly-field" aria-label="Refund module"${disabled}>${icon("trash")}</button></div>
        <div class="assembly-field" data-new-ship aria-label="Ship clusters; drop on empty space to form a new ship">
        ${spatial ? `<div class="assembly-zone-label"><span>SHIPS</span>${options.group ?
          `<div class="arrival-group-tools"><button type="button" aria-label="Group selected" data-tip="${tip("Group arrivals · Shift-click or box-select ships")}" data-group-arrivals${disabled}>${icon("assembly")}</button><button type="button" aria-label="Detach vector" data-tip="${tip("Detach arrival vector")}" data-detach-arrival${disabled}>${icon("separate")}</button><button type="button" aria-label="Reset fleet entry" data-reset-arrivals data-tip="${tip("Reset to one arrival vector")}"${disabled}>${icon("resetEntry")}</button></div>` : ""}<small class="rail-units" aria-hidden="true">${unit}</small><small class="rail-scroll-label" aria-hidden="true">Scroll ↕</small></div>` : ""}
        ${next.ships.map(s => {
          const stats = kitStats(s.modules, options.physics?.(), next.costs), showKit = rail || !!options.physics && s.id === next.selectedId;
          const numbered = rail && s.name.match(/^(.+?)\s+(\d+)$/);
          const kind = rail && s === selected &&
            (activeKit?.ship === s.id ? activeKit.kind : moduleKinds(Object.keys(s.modules))[0]);
          const n = kind ? s.modules[kind] || 0 : 0, cap = kind && purchaseLimit(s, kind);
          const stepAttrs = kind ? `data-source="${escape(s.id)}" data-kind="${kind}"` : "";
          const minusReason = next.disabled ? next.disabledReasons?.join(" ") : !n ? "No modules of this kind to refund." : "";
          const plusReason = next.disabled ? next.disabledReasons?.join(" ") : cap;
          return `<section class="ship-cluster ${(next.selectedIds || [next.selectedId]).includes(s.id) ? "chosen" : ""}" data-cluster="${escape(s.id)}"${rail ? ` style="--token-size:${Math.min(32, Math.max(24, 24 + (Math.sqrt(stats.count) - 2) * 5)).toFixed(1)}px"` : spatial ? " data-hud-obstacle" : ""}>
          <div class="cluster-heading"><button type="button" data-vessel="${escape(s.id)}" ${rail ? `aria-expanded="false" aria-description="Select for modules. Drag a module to Split or empty map space; Space picks up and Enter drops. Drag this ship token onto another to merge. Drag the linked map glyph to move its arrival group.${stats.acceleration > 0 ? ` Rated acceleration ${stats.acceleration.toFixed(2)} ${unit}${emergency(stats.acceleration)}.` : ""}${s.laneWarning ? " " + escape(s.laneWarning.message + " " + s.laneWarning.recovery) : ""}" aria-label="${escape(s.name)}; ${Object.entries(s.modules).filter(([, n]) => n).map(([k, n]) => `${n} ${escape(glyphs[k]?.[0] || k)}`).join(", ")}${
            stats.acceleration === null ? "" : `; ${stats.acceleration.toFixed(2)} ${unit}`}" tabindex="${s.id === (next.selectedId || next.ships[0]?.id) ? 0 : -1}"${disabled} data-tip="${tip(`${s.name}${stats.acceleration === 0 ? " · No thrust" : ""}`)}"${stats.acceleration === 0 || next.disabled ? "" : " data-tip-truncated"} data-tip-anchor=".cluster-heading" data-tip-placement="side" data-tip-rail data-tip-avoid="${railTipClearance}"` : `data-tip="Select ${escape(s.name)} · Drag to merge"`}>${rail ? compositionGlyph(s.modules) : icon("assembly")}${rail ? `<b class="ship-module-count">${stats.count}</b>` : ""}<span class="ship-caption">${numbered ? `<span class="ship-name has-number"><span class="name-prefix">${escape(numbered[1])}</span> <span>${numbered[2]}</span></span>` : `<span class="ship-name">${escape(s.name)}</span>`}${
            rail && stats.acceleration !== null ? `<small class="ship-acceleration${stats.acceleration === 0 ? " no-thrust" : ""}">${stats.acceleration === 0 ? "NO THRUST" : `${stats.acceleration.toFixed(2)}<span class="accel-unit"> ${unit}</span>`}</small>` : ""}${
              s.laneWarning ? `<small class="ship-lane-warning" data-lane-warning="${escape(s.id)}" data-tip="${escape(s.laneWarning.message + " " + s.laneWarning.recovery)}">BLOCKED ${Math.round(s.laneWarning.blockedFraction * 100)}%</small>` : ""}</span>${s.objective ? "<small>OBJ</small>" : ""}${s.carrierId ? icon("lock") : ""}</button>
          ${rail ? `<small class="ship-badges">${s.arrivalGroup && next.arrivalGroups?.length > 1 ? `<b>${escape(s.arrivalGroup)}</b>` : ""}<span>${stats.cost} pt</span></small>` :
            showKit ? "" : `<small class="cluster-cost">${stats.cost} pts</small>`}
          <button type="button" class="remove" data-remove="${escape(s.id)}" aria-label="Remove ${escape(s.name)}" data-tip="${tip("Refund hull")}"${rail ? ' tabindex="-1"' : ""}${disabled}>${icon("trash")}</button></div>
          <div class="cluster-modules"${rail ? " data-hud-obstacle" : ""}>${rail ? `<strong class="kit-ship-name">${escape(s.name)}</strong>` : ""}${moduleKinds(Object.keys(s.modules)).flatMap(type => Array.from({ length: s.modules[type] }, (_, i) =>
            moduleBubble(type, { label: `${s.name}: ${glyphs[type][0]} ${i + 1}`,
              tip: next.disabled && rail ? (next.disabledReasons || ["Unavailable for the current game state."]).join(" ") :
                `${glyphs[type][0]}${massOf(type) === undefined ? "" : ` · mass ${massOf(type)}`} · drag to move; Space to pick up with keyboard`,
              attrs: `data-module="${type}" data-source="${escape(s.id)}" data-index="${i + 1}"${rail ? ` tabindex="-1" data-tip-placement="side" data-tip-rail data-tip-avoid="${railTipClearance}"` : ""}${disabled}` }))).join("") || "<span class='muted'>Empty cluster</span>"}
            ${kind ? kitStepper(kind, `<input id="${root.id}-kit-count" data-kit-count ${stepAttrs} aria-label="${escape(glyphs[kind][0])} count" type="number" step="1" min="0" max="${Math.max(n, PURCHASE_LIMIT)}" value="${n}"${next.disabled ? ' readonly aria-disabled="true"' : ""}>`,
              `data-kit-step="minus" ${stepAttrs}`, `data-kit-step="plus" ${stepAttrs}`, [minusReason, plusReason]) : ""}
            ${kind && n > PURCHASE_LIMIT ? kitPurchaseNote(`${root.id}-kit-purchase-note`, n) : ""}
            ${showKit ? `<div class="kit-feedback"${kind ? ' aria-live="polite" aria-atomic="true"' : ""}>${
              kitFeedback(s, stats, kind, kind && countEdits.get(countKey(s.id, kind)))}</div>` : ""}</div>
        </section>`;
        }).join("")}
        <button type="button" class="new-cluster" data-new-ship aria-label="Split to new ship" data-tip-avoid="#scale,.module-palette,#fleetCard .instrument-heading" data-tip="${tip("Drop a module to split")}"${disabled}>${icon("separate")}<span>Split</span></button></div>
        <button type="button" class="icon-button" data-cancel-transfer hidden aria-label="Cancel module move" data-tip="Cancel module move (Escape)">${icon("close")}</button>
        ${spatial ? '<output class="drop-preview" role="status" data-drop-preview></output>' : ""}`;
      const detach = root.querySelector("[data-detach-arrival]");
      if (detach) controlAvailability(detach, [...(next.disabled ? next.disabledReasons || [] : []), !next.selectedId && "Select a ship first."].filter(Boolean));
      const group = root.querySelector("[data-group-arrivals]");
      if (group) controlAvailability(group, [...(next.disabled ? next.disabledReasons || [] : []), (next.selectedIds?.length || 0) < 2 && "Select at least two ships."].filter(Boolean));
      for (const [id, pos] of positions) {
        const cluster = [...root.querySelectorAll("[data-cluster]")].find(c => c.dataset.cluster === id);
        if (cluster) cluster.style.transform = `translate(${pos.x}px, ${pos.y}px)`;
      }
      if (picked && next.disabled) cancelPickup();
      if (pinned && pinned !== next.selectedId) { pinned = next.selectedId; expanded = pinned; }
      if (picked) {
        root.classList.add("carrying"); root.dataset.carry = picked.kind;
        root.querySelector("[data-cancel-transfer]").hidden = false;
        const source = picked.kind === "merge" ? shipButton(picked.source) : picked.kind === "add" ? root.querySelector(`[data-palette="${picked.type}"]`) :
          [...root.querySelectorAll("[data-module]")].find(b => b.dataset.source === picked.source && b.dataset.module === picked.type && Number(b.dataset.index) === picked.index);
        if (source) { source.dataset.pickedUp = ""; source.setAttribute("aria-pressed", "true"); }
      }
      paintBundle();
      const fieldEdit = selected && kitField(selected.id);
      const countEdit = fieldEdit && countEdits.get(countKey(selected.id, fieldEdit.dataset.kind));
      if (countEdit) {
        fieldEdit.value = countEdit.value;
        showKitCountEdit(fieldEdit, countEdit);
      } else if (fieldEdit) describeKitCount(fieldEdit);
      // Expand before measuring so a layout flush cannot start the open overlay's fade from hidden.
      if (rail) expand(pinned || expanded);
      if (focus && Object.keys(focus).length) [...root.querySelectorAll("button,input[data-kit-count]")].find(b =>
        Object.entries(focus).filter(([k]) => !k.startsWith("tip") && k !== "kitStepReason").every(([k, v]) => b.dataset[k] === v))?.focus({ preventScroll: true });
      if (packRail()) expand(expanded);
      const field = rail && root.querySelector(".assembly-field");
      if (field) {
        // Rerenders keep the roster scroll position so controls do not move under the pointer.
        field.scrollTop = scrollTop;
        const chosen = field.querySelector(".ship-cluster.chosen")?.getBoundingClientRect(), view = field.getBoundingClientRect();
        if (chosen && (chosen.bottom <= view.top || chosen.top >= view.bottom))
          field.scrollTop += chosen.top < view.top ? chosen.top - view.top - 4 : chosen.bottom - view.bottom + 4;
        field.toggleAttribute("data-scrollable", field.scrollHeight > field.clientHeight + 1);
        positionInventory();
      }
    }
    // Large fleets repack into at most RAIL_COLUMNS columns, then scroll; the rail never widens over the deployment entry.
    function packRail() {
      const field = rail && root.querySelector(".assembly-field");
      if (!field) return false;
      if (options.packedRail) { field.classList.add("packed"); return true; }
      field.classList.remove("packed");
      if (field.scrollHeight <= field.clientHeight + 1) return false;
      field.classList.add("packed");
      return true;
    }
    if (rail) addEventListener("resize", () => { packRail(); expand(expanded); });
    root.addEventListener("click", e => {
      if (boxClick && performance.now() - boxClick.time < 800 && Math.hypot(e.clientX - boxClick.x, e.clientY - boxClick.y) < 35) { boxClick = null; return; }
      if (suppressClick) { suppressClick = false; return; }
      const button = e.target.closest("button");
      if (!button && live && !picked && !model.disabled) {
        const heading = e.target.closest("[data-cluster]")?.querySelector("[data-vessel]");
        if (heading && !heading.disabled) options.select(heading.dataset.vessel, e);
      }
      if (!button || model.disabled) return;
      if (button.hasAttribute("data-group-arrivals")) options.group?.();
      else if (button.hasAttribute("data-detach-arrival")) options.detach?.();
      else if (button.hasAttribute("data-reset-arrivals")) options.resetArrivals?.();
      else if (picked && button.dataset.vessel) destination(button.dataset.vessel);
      else if (picked && button.hasAttribute("data-new-ship")) destination(null);
      else if (picked && button.hasAttribute("data-refund")) destination("refund");
      else if (button.dataset.palette) {
        const route = purchaseRoute(button.dataset.palette, model.ships.find(s => s.id === model.selectedId));
        if (route.blocked) {
          pickupStatus.textContent = route.tip;
          document.dispatchEvent(new CustomEvent("instrument-tooltip-show", { detail: button }));
        } else if (!model.selectedId && model.pickUnassigned) {
          cancelPickup();
          pick(button);
        } else
          submit({ kind: "add", type: button.dataset.palette, target: model.selectedId });
      }
      else if (button.dataset.remove) submit({ kind: "remove", source: button.dataset.remove });
      else if (button.dataset.kitStep) {
        const ship = model.ships.find(s => s.id === button.dataset.source);
        const type = button.dataset.kind;
        submit(button.dataset.kitStep === "plus" ? { kind: "add", type, target: ship.id } :
          { kind: "refund", type, source: ship.id, index: ship.modules[type] }, button.dataset.kitStep);
      }
      else if (button.dataset.vessel) { pinned = button.dataset.vessel; options.select(button.dataset.vessel, e); }
      else if (live && button.dataset.physicalId && e.shiftKey && !picked) toggleBundle(button);
      else if (button.dataset.module) {
        activeKit = { ship: button.dataset.source, kind: button.dataset.module };
        pinned = button.dataset.source;
        options.select(button.dataset.source, e);
        if (rail && button.isConnected) { render(model); options.countChanged?.(); }
      } else if (button.hasAttribute("data-cancel-transfer")) cancelPickup();
      else if (button.hasAttribute("data-new-ship")) options.select(null);
    });
    function editCount(input, commit = false, cancel = false) {
      if (model.disabled) return;
      const { source: target, kind: type } = input.dataset;
      const old = model.ships.find(s => s.id === target)?.modules[type] || 0, count = input.valueAsNumber;
      const edit = kitCountEdit(input, type), key = countKey(target, type);
      if (cancel || !edit.invalid && (commit || count === old)) {
        countEdits.delete(key);
        showKitCountEdit(input);
        if (cancel) input.value = old;
        else if (count !== old) {
          if (options.change({ kind: "count", type, target, count }) !== false)
            pickupStatus.textContent = `${glyphs[type][0]} count set to ${count}.`;
          else input.value = old;
        }
      } else {
        countEdits.set(key, { ...edit, ship: target, kind: type, hadModule: old > 0 });
        showKitCountEdit(input, edit);
      }
      if (input.isConnected) {
        if (model.remaining != null) {
          const ship = model.ships.find(s => s.id === target);
          input.closest(".cluster-modules").querySelector(".kit-feedback").innerHTML =
            kitFeedback(ship, kitStats(ship.modules, options.physics(), model.costs), type, countEdits.get(key));
        }
        positionInventory();
      }
      options.countChanged?.();
    }
    for (const type of ["input", "change"]) root.addEventListener(type, e => {
      if (e.target.matches("[data-kit-count]")) editCount(e.target, type === "change");
    });
    root.addEventListener("keydown", e => {
      if (e.key === "Tab" && !picked && hasCountEdit(e.target) && e.target.checkValidity()) {
        e.preventDefault(); e.stopPropagation();
        const { source, kind } = e.target.dataset;
        editCount(e.target, true);
        const field = kitField(source);
        const token = [...root.querySelectorAll("[data-module]")].find(el => el.dataset.source === source && el.dataset.module === kind);
        countCommitFocus(field, e.shiftKey, token || shipButton(source));
        return;
      }
      if (["Enter", "Escape"].includes(e.key) && e.target.matches("[data-kit-count]")) {
        e.preventDefault(); e.stopPropagation();
        editCount(e.target, true, e.key === "Escape");
        return;
      }
      if (live && e.key === "Escape" && bundleDrag) {
        e.preventDefault(); e.stopPropagation();
        motion.cancel();
        const { box, button, id } = bundleDrag;
        bundleDrag = null;
        box?.remove();
        if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
        return;
      }
      if ((spatial || live) && e.key === "Escape" && drag) {
        e.preventDefault(); e.stopPropagation();
        motion.cancel();
        drag.box?.remove();
        if (drag.cluster) {
          positions.set(drag.action.source, drag.startPosition);
          drag.cluster.style.transform = `translate(${drag.startPosition.x}px, ${drag.startPosition.y}px)`;
        }
        if (root.hasPointerCapture(drag.id)) root.releasePointerCapture(drag.id);
        ghost?.remove(); ghost = null; drag = null; cancelPickup(); return;
      }
      if (e.key === "Escape" && picked) { e.preventDefault(); e.stopPropagation(); cancelPickup(true); return; }
      if (live && e.key === "Escape" && bundle.size) {
        e.preventDefault(); e.stopPropagation(); bundle.clear(); paintBundle(); return;
      }
      if (picked && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Tab", "Enter"].includes(e.key)) {
        e.preventDefault(); e.stopPropagation();
        const list = targets();
        if (e.key === "Enter") {
          const b = document.activeElement;
          if (list.includes(b)) destination(targetId(b));
        } else {
          const b = nextModuleTarget(list, document.activeElement, e.key, e.shiftKey);
          if (b) {
            b.focus();
            root.querySelectorAll(".drop-target").forEach(el => el.classList.remove("drop-target")); b.classList.add("drop-target");
            const r = b.getBoundingClientRect(); preview(picked, targetId(b), { clientX: r.right, clientY: r.top }, r);
          }
        }
        return;
      }
      const ship = e.target.closest("[data-vessel]"), module = e.target.closest("[data-module]");
      if (rail && (ship || module) && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        const list = ship ? shipButtons() : [...module.closest(".cluster-modules").querySelectorAll("[data-module]")];
        const b = nextModuleTarget(list, ship || module, e.key, false);
        e.preventDefault(); e.stopPropagation(); b?.focus(); return;
      }
      const button = e.target.closest("[data-module], [data-palette], [data-vessel]");
      if (!button || button.disabled || button.getAttribute("aria-disabled") === "true" || model.disabled || ![" ", "Enter"].includes(e.key) ||
        (e.key === "Enter" && (!live || button.dataset.vessel))) return;
      e.preventDefault(); e.stopPropagation();
      if (live && !picked && button.dataset.physicalId && e.shiftKey && e.key === " ") { toggleBundle(button); return; }
      if (picked) cancelPickup(true);
      else pick(button);
    });
    root.addEventListener("pointerdown", e => {
      if (drag || bundleDrag) return;
      if (spatial && !model.disabled && e.button === 0 && e.target.matches(".assembly-field")) {
        root.tabIndex = -1; root.focus({ preventScroll: true });
        const box = document.createElement("div"); box.className = "assembly-selection-box"; root.append(box);
        drag = { box, x: e.clientX, y: e.clientY, id: e.pointerId, additive: e.shiftKey };
        root.setPointerCapture(e.pointerId); return;
      }
      const button = e.target.closest("[data-module], [data-palette], [data-vessel]");
      if (!button || button.disabled || model.disabled || e.button !== 0) return;
      if (live && e.shiftKey && button.dataset.physicalId) {
        bundleDrag = { button, x: e.clientX, y: e.clientY, id: e.pointerId };
        button.setPointerCapture(e.pointerId);
        return;
      }
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId, button,
        action: pickupAction(button) };
      if (spatial || live) { root.classList.add("carrying"); root.dataset.carry = drag.action.kind; }
      if (spatial && button.dataset.vessel && !rail) {
        drag.cluster = button.closest("[data-cluster]");
        drag.startPosition = positions.get(button.dataset.vessel) || { x: 0, y: 0 };
      }
    });
    const motion = latestFrame(paintMove);
    root.addEventListener("pointermove", e => {
      if (bundleDrag?.id === e.pointerId) {
        if (!bundleDrag.box && Math.hypot(e.clientX - bundleDrag.x, e.clientY - bundleDrag.y) >= 7) {
          bundleDrag.box = document.createElement("div");
          bundleDrag.box.className = "assembly-selection-box";
          document.body.append(bundleDrag.box);
          document.dispatchEvent(new Event("tactical-dismiss-tooltip"));
        }
        if (bundleDrag.box) motion.move(e);
        return;
      }
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.box) { motion.move(e); return; }
      if (!ghost && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) return;
      e.preventDefault();
      if (!ghost) {
        root.setPointerCapture(e.pointerId); root.classList.add("carrying"); ghost = makeModuleGhost(drag.action.type);
        root.querySelectorAll(".drop-target").forEach(el => el.classList.remove("drop-target"));
        document.dispatchEvent(new Event("tactical-dismiss-tooltip"));
      }
      motion.move(e);
    });
    function paintMove(e) {
      const active = bundleDrag?.id === e.pointerId ? bundleDrag : drag;
      if (!active || active.id !== e.pointerId) return;
      if (active.box) {
        Object.assign(active.box.style, { left: `${Math.min(e.clientX, active.x)}px`, top: `${Math.min(e.clientY, active.y)}px`,
          width: `${Math.abs(e.clientX - active.x)}px`, height: `${Math.abs(e.clientY - active.y)}px` });
        return;
      }
      if (!ghost) return;
      ghost.style.left = e.clientX + "px"; ghost.style.top = e.clientY + "px";
      if (spatial && drag.cluster) {
        const old = positions.get(drag.action.source) || { x: 0, y: 0 };
        const field = root.querySelector(".assembly-field").getBoundingClientRect(), r = drag.cluster.getBoundingClientRect();
        const dx = Math.max(field.left - r.left, Math.min(field.right - r.right, e.clientX - drag.x));
        const dy = Math.max(field.top + 48 - r.top, Math.min(field.bottom - r.bottom, e.clientY - drag.y));
        drag.cluster.style.transform = `translate(${old.x + dx}px, ${old.y + dy}px)`;
        drag.position = { x: old.x + dx, y: old.y + dy };
        drag.x = e.clientX; drag.y = e.clientY; positions.set(drag.action.source, drag.position);
        return;
      }
      const pointed = document.elementFromPoint(e.clientX, e.clientY);
      const target = pointed?.closest(spatial ? "[data-cluster], [data-refund], .new-cluster, .assembly-field" : "[data-cluster], [data-refund], .new-cluster");
      const id = targetAt(pointed), mergeEligible = drag.action.kind !== "merge" ||
        id && id !== "refund" && id !== drag.action.source && !model.ships.find(s => s.id === id)?.carrierId;
      const eligible = mergeEligible && (drag.action.kind !== "add" ||
        id !== "refund" && !purchaseDestinationReason(drag.action.type, id));
      const highlighted = target && root.contains(target) && eligible ? target : null;
      if (drag.highlighted !== highlighted) {
        drag.highlighted?.classList.remove("drop-target");
        highlighted?.classList.add("drop-target");
        drag.highlighted = highlighted;
      }
      if (spatial && id !== undefined && eligible) preview(drag.action, id, e);
      else if (drag.preview) { drag.preview.status.textContent = ""; drag.preview = null; }
    }
    function end(e) {
      if (bundleDrag?.id === e.pointerId) {
        motion.cancel();
        if (e.type === "pointerup" && bundleDrag.box) paintMove(e);
        const { button, box } = bundleDrag;
        bundleDrag = null;
        if (!box) return;
        const r = box.getBoundingClientRect();
        box.remove();
        if (e.type === "pointercancel") return;
        if (bundleSource !== button.dataset.source) { bundle.clear(); bundleSource = button.dataset.source; }
        for (const chip of button.closest("[data-cluster]").querySelectorAll("[data-physical-id]")) {
          const q = chip.getBoundingClientRect();
          if (q.left <= r.right && q.right >= r.left && q.top <= r.bottom && q.bottom >= r.top)
            bundle.add(chip.dataset.physicalId);
        }
        paintBundle();
        pickupStatus.textContent = `${bundle.size} modules selected. Space to pick up or drag a selected module.`;
        boxClick = { x: e.clientX, y: e.clientY, time: performance.now() };
        return;
      }
      if (drag?.id !== e.pointerId) return;
      motion.cancel();
      if (e.type === "pointerup" && (drag.box || drag.cluster && ghost)) paintMove(e);
      if (drag.box) {
        const r = drag.box.getBoundingClientRect(), ids = [...root.querySelectorAll("[data-cluster]")].filter(c => {
          const q = c.getBoundingClientRect(); return q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top;
        }).map(c => c.dataset.cluster);
        drag.box.remove(); const additive = drag.additive; root.releasePointerCapture(drag.id); drag = null;
        boxClick = { x: e.clientX, y: e.clientY, time: performance.now() };
        if (e.type !== "pointercancel") options.selectMany?.(ids, additive);
        return;
      }
      const action = drag.action, moved = !!ghost;
      const movingCluster = drag.cluster;
      const startPosition = drag.startPosition;
      const pointed = moved && e.type === "pointerup" && !movingCluster ? document.elementFromPoint(e.clientX, e.clientY) : null;
      const spatialTarget = spatial ? targetAt(pointed) : undefined;
      if (root.hasPointerCapture(drag.id)) root.releasePointerCapture(drag.id);
      ghost?.remove(); ghost = null; drag = null;
      root.querySelectorAll(".drop-target").forEach(el => el.classList.remove("drop-target"));
      root.classList.remove("carrying"); delete root.dataset.carry;
      const status = root.querySelector("[data-drop-preview]"); if (status) status.textContent = "";
      if (movingCluster && spatial) {
        const r = movingCluster.getBoundingClientRect();
        if (e.type === "pointercancel" || [...root.querySelectorAll("[data-cluster]")].some(c => {
          if (c === movingCluster) return false;
          const q = c.getBoundingClientRect();
          return r.left < q.right + 4 && r.right > q.left - 4 && r.top < q.bottom + 4 && r.bottom > q.top - 4;
        })) {
          positions.set(action.source, startPosition);
          movingCluster.style.transform = `translate(${startPosition.x}px, ${startPosition.y}px)`;
        }
        suppressClick = moved; setTimeout(() => { suppressClick = false; }, 0);
        return;
      }
      if (e.type === "pointercancel") { cancelPickup(); return; }
      if (!moved) return;
      if (rail && action.kind === "merge") {
        closeIntent();
        if (spatialTarget && spatialTarget !== "refund" && spatialTarget !== action.source &&
          !model.ships.find(s => s.id === action.source)?.carrierId && !model.ships.find(s => s.id === spatialTarget)?.carrierId)
          submit({ ...action, target: spatialTarget });
        return;
      }
      suppressClick = true; setTimeout(() => { suppressClick = false; }, 0);
      if (spatial) {
        const target = spatialTarget;
        if (target === undefined) return;
        if (target === "refund") { if (action.source) submit({ ...action, kind: "refund" }); }
        else submit({ ...action, target });
        return;
      }
      if (!pointed || !root.contains(pointed)) return;
      const cluster = pointed.closest("[data-cluster]"), refund = pointed.closest("[data-refund]");
      if (refund && action.source && action.kind !== "merge") submit({ ...action, kind: "refund" });
      else if (cluster) submit({ ...action, target: cluster.dataset.cluster });
      else if (pointed.closest("[data-new-ship]") && action.kind !== "merge") submit({ ...action, target: null });
    }
    root.addEventListener("pointerup", end); root.addEventListener("pointercancel", end);
    if (spatial) {
      let menu;
      const open = e => {
        const cluster = e.target.closest("[data-cluster]"); if (!cluster || model.disabled) return;
        e.preventDefault(); const id = cluster.dataset.cluster, ship = model.ships.find(s => s.id === id);
        menu ||= options.contextMenu?.() || contextMenu();
        menu.open({ x: e.clientX, y: e.clientY, title: ship.name, actions: [
          { id: "merge", label: "Merge into…", glyph: "dock",
            disabled: !!ship.carrierId || !model.ships.some(s => s.id !== id && !s.carrierId),
            hint: ship.carrierId ? "Unmount this reserve first." : !model.ships.some(s => s.id !== id && !s.carrierId) ? "No independent destination." : "",
            run() { const b = shipButton(id); if (b) pick(b); } },
          ...(options.hullSetup ? [{ id: "hull", label: "Hull setup…", glyph: "precision", run() { options.hullSetup(id, shipButton(id)); } }] : []),
          { id: "rename", label: "Rename", glyph: "assembly", run() {
            const row = shipButton(id)?.closest("[data-cluster]") || cluster;
            const existing = root.querySelector(".cluster-rename-edit");
            if (row.contains(existing)) { existing.querySelector("input").focus(); return; }
            existing?.remove();
            const field = document.createElement("div"), input = document.createElement("input"), error = document.createElement("small");
            field.className = "cluster-rename-edit";
            input.className = "cluster-rename"; input.value = ship.name; input.maxLength = 60;
            input.setAttribute("aria-label", "Ship name");
            error.id = `${root.id}-rename-error`; error.className = "field-error";
            error.setAttribute("role", "alert");
            field.append(input, error); row.append(field);
            let done = false;
            const finish = (save, restoreFocus = false) => {
              if (done) return;
              const name = input.value.trim();
              if (save && !name) {
                input.setAttribute("aria-invalid", "true");
                input.setAttribute("aria-describedby", error.id);
                error.textContent = "Enter a ship name.";
                positionInventory();
                return;
              }
              done = true; field.remove();
              if (save && name !== ship.name && options.rename) {
                const label = `Renamed ${ship.name} to ${name}.`;
                options.rename(id, name, label);
                announce(`${label} ${undoShortcut()} to undo.`);
              }
              if (restoreFocus) shipButton(id)?.focus({ preventScroll: true });
            };
            input.addEventListener("input", () => {
              if (!input.value.trim() || !error.textContent) return;
              input.removeAttribute("aria-invalid");
              input.removeAttribute("aria-describedby");
              error.textContent = "";
              positionInventory();
            });
            input.addEventListener("keydown", e => { e.stopPropagation(); if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); finish(e.key === "Enter", true); } });
            input.addEventListener("blur", () => finish(true));
            input.focus(); input.select();
          } },
          ...(options.duplicate ? [{ id: "duplicate", label: "Duplicate", glyph: "plus", run() { options.duplicate(id); } }] : []),
          { id: "disband", label: "Disband / refund all", glyph: "trash", run() { submit({ kind: "remove", source: id }); } },
        ] });
      };
      root.addEventListener("contextmenu", open);
      root.addEventListener("keydown", e => { if (e.key === "ContextMenu" || e.key === "F10" && e.shiftKey) {
        const r = e.target.getBoundingClientRect(); open({ target: e.target, clientX: r.left, clientY: r.bottom, preventDefault: () => e.preventDefault() });
      } });
    }
    guardAvailability(root);
    return { render, positionInventory, countIssues, hasCountEdit, clearCountEdits, announce, focusRefund() {
      pinned = model?.selectedId || model?.ships[0]?.id;
      shipButton(pinned)?.scrollIntoView({ block: "nearest", inline: "nearest" });
      expand(pinned);
      root.querySelector(".expanded [data-module]")?.focus({ preventScroll: true });
    } };
  }
  function instrumentButton(button, type, label) {
    if (!button) return;
    button.classList.add("icon-button"); button.innerHTML = icon(type);
    button.setAttribute("aria-label", label); button.dataset.tip = label;
  }
  let selectSequence = 0;
  function placeFloating(element, left, top) {
    // Filtered glass instruments can establish a fixed-position containing block.
    element.style.left = "0px"; element.style.top = "0px";
    const origin = element.getBoundingClientRect();
    element.style.left = `${left - origin.left}px`; element.style.top = `${top - origin.top}px`;
  }
  const enhancedSelects = new WeakMap();
  function instrumentSelect(select) {
    if (enhancedSelects.has(select)) return enhancedSelects.get(select);
    const labels = [...(select.labels || [])];
    const wrapper = document.createElement("span"), button = document.createElement("button"),
      popup = document.createElement("div"), id = `instrument-options-${++selectSequence}`;
    wrapper.className = "instrument-select";
    button.type = "button"; button.className = "instrument-combobox";
    button.id = select.id ? `${select.id}-combobox` : `${id}-button`;
    button.setAttribute("role", "combobox"); button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-controls", id); button.setAttribute("aria-expanded", "false");
    popup.id = id; popup.className = "instrument-listbox"; popup.setAttribute("role", "listbox"); popup.hidden = true;
    popup.setAttribute("aria-labelledby", button.id);
    if (typeof popup.showPopover === "function") popup.setAttribute("popover", "manual");
    select.before(wrapper); wrapper.append(button);
    select.classList.add("instrument-native-select"); select.setAttribute("aria-hidden", "true"); select.tabIndex = -1;
    let active = -1, open = false, signature = "", typed = "", typedAt = 0;
    function name() {
      const labelled = select.getAttribute("aria-labelledby");
      if (labelled) button.setAttribute("aria-labelledby", labelled);
      else {
        const label = labels.map(el => {
          const copy = el.cloneNode(true);
          copy.querySelectorAll("select,button,.instrument-select,[data-tip]").forEach(node => node.remove());
          return copy.textContent.trim();
        }).join(" ");
        button.setAttribute("aria-label", select.getAttribute("aria-label") || label || select.title || "Choose an option");
      }
      for (const attr of ["aria-describedby", "aria-description", "aria-invalid", "title", "data-tip"]) {
        if (select.hasAttribute(attr)) button.setAttribute(attr, select.getAttribute(attr));
        else button.removeAttribute(attr);
      }
    }
    function unavailable() { return select.matches(":disabled") || select.getAttribute("aria-disabled") === "true"; }
    function place() {
      const r = button.getBoundingClientRect(), margin = 8, below = innerHeight - r.bottom - margin,
        above = r.top - margin, flip = below < Math.min(popup.scrollHeight, 240) && above > below;
      popup.style.minWidth = `${Math.min(innerWidth - 16, Math.max(r.width, 150))}px`;
      popup.style.maxWidth = `${Math.min(440, innerWidth - 16)}px`;
      popup.style.maxHeight = `${Math.max(30, Math.min(360, flip ? above - 4 : below - 4))}px`;
      placeFloating(popup, Math.max(margin, Math.min(innerWidth - popup.offsetWidth - margin, r.left)),
        flip ? Math.max(margin, r.top - popup.offsetHeight - 4) : r.bottom + 4);
    }
    function highlight(index) {
      active = index;
      const rows = [...popup.children];
      rows.forEach((row, i) => row.classList.toggle("active", i === active));
      const row = rows[active];
      if (row) {
        button.setAttribute("aria-activedescendant", row.id);
        row.scrollIntoView({ block: "nearest" });
        name();
        const tip = row.dataset.tip || select.dataset.tip;
        if (tip) {
          button.dataset.tip = tip;
          button.setAttribute("aria-description", tip);
        }
        document.dispatchEvent(new CustomEvent("instrument-tooltip-show", { detail: tip ? button : null }));
      } else button.removeAttribute("aria-activedescendant");
    }
    function sync() {
      const options = [...select.options];
      const next = JSON.stringify(options.map(o => [o.textContent, o.label, o.value, o.disabled, o.hidden, o.parentElement.disabled, o.dataset.tip]));
      if (next !== signature) {
        signature = next;
        popup.replaceChildren(...options.map((option, i) => {
          const row = document.createElement("div");
          row.id = `${id}-${i}`; row.setAttribute("role", "option"); row.textContent = option.label || option.textContent;
          row.hidden = option.hidden; row.dataset.index = i;
          row.setAttribute("aria-disabled", String(option.disabled || !!option.parentElement.disabled));
          if (option.dataset.tip) { row.dataset.tip = option.dataset.tip; row.setAttribute("aria-description", option.dataset.tip); }
          return row;
        }));
        active = select.selectedIndex;
      }
      button.textContent = options[select.selectedIndex]?.label || options[select.selectedIndex]?.textContent || "—";
      button.disabled = false; button.setAttribute("aria-disabled", String(unavailable()));
      wrapper.hidden = select.hidden;
      name();
      if (unavailable()) {
        const reason = select.getAttribute("aria-description") || select.dataset.disabledReason || select.dataset.tip || select.title ||
          "Unavailable for the current game state.";
        button.dataset.tip = reason; button.setAttribute("aria-description", reason);
      }
      document.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { detail: button }));
      [...popup.children].forEach((row, i) => row.setAttribute("aria-selected", String(i === select.selectedIndex)));
      if (open) {
        if (unavailable() || select.hidden || !button.getClientRects().length) close(false);
        else { place(); highlight(active); }
      }
    }
    function close(focus = true) {
      if (typeof popup.hidePopover === "function" && popup.matches(":popover-open")) popup.hidePopover();
      open = false; popup.hidden = true; button.setAttribute("aria-expanded", "false");
      button.removeAttribute("aria-activedescendant"); typed = "";
      if (focus && button.isConnected) button.focus({ preventScroll: true });
      name();
      document.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { detail: button }));
    }
    function enabled() {
      return [...popup.children].filter(row => !row.hidden && row.getAttribute("aria-disabled") !== "true").map(row => Number(row.dataset.index));
    }
    function navigable() {
      return [...popup.children].filter(row => !row.hidden &&
        (row.getAttribute("aria-disabled") !== "true" || row.dataset.tip)).map(row => Number(row.dataset.index));
    }
    function show() {
      sync();
      if (unavailable() || wrapper.hidden) return;
      document.dispatchEvent(new CustomEvent("instrument-select-open", { detail: button }));
      (select.closest("dialog") || document.body).append(popup);
      open = true; popup.hidden = false; button.setAttribute("aria-expanded", "true");
      popup.showPopover?.();
      place(); highlight(enabled().includes(select.selectedIndex) ? select.selectedIndex : enabled()[0] ?? -1);
    }
    function commit(index) {
      if (unavailable() || !enabled().includes(index)) return;
      const changed = select.selectedIndex !== index;
      select.selectedIndex = index; sync(); close();
      if (changed) select.dispatchEvent(new Event("change", { bubbles: true }));
    }
    button.addEventListener("click", e => { e.preventDefault(); open ? close() : show(); });
    button.addEventListener("keydown", e => {
      const keys = ["Enter", " ", "Escape", "ArrowUp", "ArrowDown", "Home", "End"];
      if (e.key === "Escape" && !open) return;
      if (unavailable()) {
        if (keys.includes(e.key) && e.key !== "Escape" || e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault(); e.stopPropagation();
        }
        return;
      }
      if (keys.includes(e.key)) {
        e.preventDefault(); e.stopPropagation();
        if (e.key === "Escape") { close(); return; }
        if (!open) { show(); if (["Enter", " "].includes(e.key) || e.altKey) return; }
        else if (["Enter", " "].includes(e.key)) { commit(active); return; }
        const list = navigable(), current = list.indexOf(active);
        if (e.key === "Home") highlight(list[0] ?? -1);
        else if (e.key === "End") highlight(list.at(-1) ?? -1);
        else if (e.key === "ArrowDown") highlight(list[Math.min(list.length - 1, current + 1)] ?? -1);
        else if (e.key === "ArrowUp") highlight(list[Math.max(0, current - 1)] ?? -1);
      } else if (e.key === "Tab") close(false);
      else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault(); e.stopPropagation();
        if (!open) show();
        const now = performance.now(); typed = now - typedAt > 700 ? e.key : typed + e.key; typedAt = now;
        const query = [...typed].every(c => c.toLowerCase() === typed[0].toLowerCase()) ? typed[0] : typed;
        const list = enabled(), start = list.indexOf(active);
        const ordered = [...list.slice(start + 1), ...list.slice(0, start + 1)];
        const match = ordered.find(i => popup.children[i].textContent.trim().toLocaleLowerCase().startsWith(query.toLocaleLowerCase()));
        if (match !== undefined) highlight(match);
      }
    });
    popup.addEventListener("pointerdown", e => e.preventDefault());
    popup.addEventListener("pointermove", e => {
      const row = e.target.closest('[role="option"]');
      if (row && navigable().includes(Number(row.dataset.index))) highlight(Number(row.dataset.index));
    });
    popup.addEventListener("click", e => {
      const row = e.target.closest('[role="option"]'); if (row) commit(Number(row.dataset.index));
    });
    const outside = e => { if (open && !wrapper.contains(e.target) && !popup.contains(e.target)) close(false); };
    const other = e => { if (open && e.detail !== button) close(false); };
    const reposition = e => { if (open && !popup.contains(e.target)) place(); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("instrument-select-open", other);
    document.addEventListener("scroll", reposition, true); window.addEventListener("resize", reposition);
    const labelFocus = e => {
      if (e.target.closest("button,input,textarea,a") || e.target === select) return;
      e.preventDefault(); button.focus({ preventScroll: true });
    };
    labels.forEach(label => label.addEventListener("click", labelFocus));
    select.addEventListener("change", sync);
    // Native properties stay authoritative; existing adapters do not need a new API.
    for (const property of ["value", "selectedIndex", "disabled"]) {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, property);
      Object.defineProperty(select, property, { configurable: true, get() { return descriptor.get.call(this); },
        set(value) { descriptor.set.call(this, value); sync(); } });
    }
    const observer = new MutationObserver(sync);
    observer.observe(select, { childList: true, subtree: true, characterData: true, attributes: true });
    const api = { sync, close, button, destroy() {
      close(false); observer.disconnect(); document.removeEventListener("pointerdown", outside);
      document.removeEventListener("instrument-select-open", other); document.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition); select.removeEventListener("change", sync);
      labels.forEach(label => label.removeEventListener("click", labelFocus));
      for (const property of ["value", "selectedIndex", "disabled"]) delete select[property];
      select.classList.remove("instrument-native-select"); select.removeAttribute("aria-hidden"); select.removeAttribute("tabindex");
      popup.remove(); wrapper.remove(); enhancedSelects.delete(select);
    } };
    enhancedSelects.set(select, api); sync();
    return api;
  }
  function enhanceSelects(root) {
    const install = () => root.querySelectorAll("select:not([hidden]):not([multiple]):not([data-native])").forEach(instrumentSelect);
    install();
    const observer = new MutationObserver(records => {
      if (records.some(r => [...r.addedNodes].some(n => n.nodeType === 1 && (n.matches("select") || n.querySelector("select"))))) install();
      for (const r of records) for (const n of r.removedNodes) if (n.nodeType === 1) {
        const selects = [ ...(n.matches("select") ? [n] : []), ...n.querySelectorAll("select") ];
        selects.filter(s => !s.isConnected).forEach(s => enhancedSelects.get(s)?.destroy());
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    return observer;
  }
  function frameRect(rect, pad = 0, viewport = { width: innerWidth, height: innerHeight }, margin = pad) {
    const left = Math.max(margin, rect.left - pad), top = Math.max(margin, rect.top - pad);
    const right = Math.min(viewport.width - margin, rect.right + pad);
    const bottom = Math.min(viewport.height - margin, rect.bottom + pad);
    return { left, top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
  }
  function hudObstacles(exclude = []) {
    const pad = 8;
    return [...document.querySelectorAll("[data-hud-obstacle]")].flatMap(element => {
      if (exclude.some(el => el && (el === element || el.contains(element))) || getComputedStyle(element).visibility !== "visible") return [];
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      return width && height ? [{ element, left: left - pad, top: top - pad, right: right + pad, bottom: bottom + pad,
        width: width + 2 * pad, height: height + 2 * pad }] : [];
    });
  }
  function safeViewportRect(exclude = [], bounds = { left: 0, top: 0, right: innerWidth, bottom: innerHeight }) {
    let rect = { left: bounds.left + 16, right: bounds.right - 16, top: bounds.top + 16, bottom: bounds.bottom - 16 };
    const area = ({ left, top, right, bottom }) => Math.max(0, right - left) * Math.max(0, bottom - top);
    for (const { left, right, top, bottom } of hudObstacles(exclude)) {
      if (left >= rect.right || right <= rect.left || top >= rect.bottom || bottom <= rect.top) continue;
      rect = [{ ...rect, left: right }, { ...rect, right: left }, { ...rect, top: bottom }, { ...rect, bottom: top }]
        .reduce((a, b) => area(b) > area(a) ? b : a);
    }
    return { ...rect, width: Math.max(0, rect.right - rect.left), height: Math.max(0, rect.bottom - rect.top) };
  }
  function mapInsets(element, panels) {
    const r = element.getBoundingClientRect(), insets = { left: 16, right: 16, top: 64, bottom: 28 };
    for (const panel of panels) {
      if (!panel || !panel.getClientRects().length) continue;
      const p = panel.getBoundingClientRect();
      if (p.bottom <= r.top || p.top >= r.bottom) continue;
      if (r.width <= 780 && p.top < r.top + r.height * .35 && p.width < r.width * .75) insets.top = Math.max(insets.top, p.bottom - r.top + 12);
      else if (r.width <= 780) insets.bottom = Math.max(insets.bottom, r.bottom - p.top + 24);
      else if (p.left < r.left + r.width / 2) insets.left = Math.max(insets.left, p.right - r.left + 24);
      else insets.right = Math.max(insets.right, r.right - p.left + 24);
    }
    return insets;
  }
  function edgeThreats(contacts, { time, layer, scales, point, width, height, insets, obstacles = [], max = 6 }) {
    const rect = { left: insets.left + 24, top: insets.top + 20,
      right: width - insets.right - 24, bottom: height - insets.bottom - 20 };
    if (rect.right <= rect.left || rect.bottom <= rect.top) return [];
    const center = { x: (rect.left + rect.right) / 2, y: (rect.top + rect.bottom) / 2 }, clusters = [];
    for (const c of contacts) {
      if (c.kind !== "track" || ![c.x, c.y, c.deliveredAt].every(Number.isFinite) ||
        c.deliveredAt > time || !Number.isFinite(scales[c.layer ?? 0])) continue;
      const ratio = scales[layer] / scales[c.layer ?? 0], q = point({ x: c.x * ratio, y: c.y * ratio });
      if ((c.layer ?? 0) === layer && q.x >= 0 && q.x <= width && q.y >= 0 && q.y <= height) continue;
      const dx = q.x - center.x, dy = q.y - center.y;
      if (!dx && !dy) continue;
      const distance = Math.min(dx ? (dx > 0 ? rect.right - center.x : rect.left - center.x) / dx : Infinity,
        dy ? (dy > 0 ? rect.bottom - center.y : rect.top - center.y) / dy : Infinity);
      let x = center.x + dx * distance, y = center.y + dy * distance;
      // Slide along the same edge past instruments rather than placing a warning underneath one.
      const vertical = Math.abs(x - rect.left) < 1 || Math.abs(x - rect.right) < 1;
      const hits = (x, y) => obstacles.some(r => x + 32 > r.left && x - 32 < r.right && y + 18 > r.top && y - 18 < r.bottom);
      if (hits(x, y)) {
        const candidates = obstacles.flatMap(r => vertical ? [r.top - 20, r.bottom + 20] : [r.left - 34, r.right + 34])
          .filter(v => vertical ? v >= rect.top && v <= rect.bottom : v >= rect.left && v <= rect.right)
          .sort((a, b) => Math.abs(a - (vertical ? y : x)) - Math.abs(b - (vertical ? y : x)));
        const next = candidates.find(v => !hits(vertical ? x : v, vertical ? v : y));
        if (next === undefined) continue;
        if (vertical) y = next; else x = next;
      }
      const nearby = clusters.find(g => Math.hypot(g.x - x, g.y - y) < 64);
      if (nearby) { nearby.contacts.push(c); nearby.latest = Math.max(nearby.latest, c.deliveredAt); }
      else clusters.push({ x, y, angle: Math.atan2(dy, dx), contacts: [c], latest: c.deliveredAt });
    }
    clusters.sort((a, b) => b.latest - a.latest);
    const shown = clusters.slice(0, max);
    if (clusters.length > max) shown[max - 1].overflow = clusters.slice(max).reduce((n, g) => n + g.contacts.length, 0);
    return shown;
  }
  function pathState(sealed, draft) {
    return sealed ? { kind: "sealed", dash: [], glyph: "lock" } :
      draft ? { kind: "draft", dash: [5, 5], glyph: "draft" } : { kind: "standing", dash: [], glyph: null };
  }
  function commandReference(shortcutKeys) {
    const dialog = document.createElement("dialog");
    dialog.className = "instrument-help";
    dialog.setAttribute("aria-labelledby", "command-reference-title");
    const defaults = { fit: "F", viewGateway: "H", allLayers: "L", dock: "K", box: "B", burn: "N", clearBurn: "Delete",
      emergency: "E", terminal: "A", evasive: "X", formation: "Q", regroup: "G", threats: "J", paths: "T",
      orbits: "O", evidence: "I", spectra: "P", moduleArcs: "M", laserPick: "D", overview: "Z" };
    const keys = (...labels) => labels.map(label => `<kbd>${label}</kbd>`).join(" ");
    const binding = id => `<kbd data-help-key="${id}">${defaults[id]}</kbd>`;
    const list = rows => `<ul class="help-list">${rows.map(([lead, text]) => `<li><strong>${lead}</strong> ${text}</li>`).join("")}</ul>`;
    const card = (title, body) => `<section class="help-card"><h3>${title}</h3>${body}</section>`;
    const grid = contents => `<div class="help-grid">${contents.join("")}</div>`;
    const quickStart = grid([
      card("Fleet Assembly", list([
        ["Fit a module.", "Drag it from the palette onto a ship, or click the ship and then the palette module."],
        ...(shortcutKeys?.()?.overview ? [["Check the cost.", "Select a module and type a count to preview hull cost, rated acceleration and the fleet balance. Enter applies it; Escape cancels."]] : []),
        ["Build or merge.", "Drag a module to Split or empty space for a new hull. Drag a hull onto another to merge."],
        ["Refund.", "Drop a module on Trash."],
        ["Manage a hull.", `Right-click or press ${keys("Shift+F10")} for Rename, Duplicate or Disband.`],
        ["Undo.", keys("Ctrl/Cmd+Z")],
      ])),
      card("Flight & Orders", list([
        ["Choose a destination.", "With ships selected, right-click a map object for Transit, Orbit, Intercept, Capture or Meet here."],
        ["Plot flight sequence.", `${binding("burn")} adds or selects a burn. Drag the diamond for timing, the arrow for course and thrust, and the end handle for duration.`],
        ["Read the plot.", `<span class="help-path" aria-hidden="true"></span> Solid: standing · <span class="help-path is-draft" aria-hidden="true"></span> Dashed: draft · ${icon("lock")} Lock: sealed.`],
        ["Commit orders.", "Continue keeps standing orders. Review each ship in Planning status before choosing End Turn."],
      ])),
      card("Layers & Arrival", list([
        ...(shortcutKeys?.()?.overview ? [["Strategic overview.", `${binding("overview")} at NOW lists hulls needing review first. Expand idle hulls or focus a site, formation or hull without issuing orders.`]] : []),
        ["Switch layers.", `${keys("0")} Normal space (planets, relics, capture) · ${keys("1")} ¼ scale · ${keys("2")} ¹⁄₁₆ scale.`],
        ["Find your fleet.", `In Relic Run, open the ${keys("▸N")} ship count next to a layer. Select a fleet or hull to frame it.`],
        ["Peek through a gateway.", `Double-click it or use ${binding("viewGateway")} over a gateway with the map focused.`],
        ["Set your arrival.", `Drag the entry glyph or the vector tip. Use ${keys("Shift+V")} for precision.`],
      ])),
      card("Evidence, Not Truth", `<dl class="help-legend">
        <div><dt><i class="help-swatch is-own" aria-hidden="true"></i> Cyan / blue</dt><dd>Own fleet</dd></div>
        <div><dt><i class="help-swatch is-contact" aria-hidden="true"></i> Amber</dt><dd>Delivered contact estimate</dd></div>
        <div><dt><i class="help-swatch is-relic" aria-hidden="true"></i> Violet</dt><dd>Relic</dd></div>
        <div><dt><i class="help-swatch is-uncertain" aria-hidden="true"></i> Faint fans / rings</dt><dd>Uncertainty</dd></div>
      </dl><p>Arcs are schematic, not weapon ranges.</p>`),
    ]);
    const shortcuts = (title, rows) => card(title, `<dl class="help-shortcuts">${rows.map(([name, value]) =>
      `<div><dt>${name}</dt><dd>${value}</dd></div>`).join("")}</dl>`);
    const shortcutPanel = grid([
      shortcuts("Camera & Layers", [
        ...(shortcutKeys?.()?.overview ? [["Strategic overview", binding("overview")]] : []),
        ["Switch layer", keys("0", "1", "2")], ["Fit selection", binding("fit")], ["Fit whole system", keys("Home")],
        ...(shortcutKeys?.()?.dock ? [["Include nearby contacts", `${keys("Shift")} + Fit selection`]] : []),
        ["Expand layer list (Relic Run)", `${keys("Enter")} on Layers disclosure`],
        ["Zoom in / out", keys("+", "−")], ["Pan map", keys("Arrows")], ["View other side of gateway", binding("viewGateway")],
        ["Toggle faded layers", binding("allLayers")],
        ...(shortcutKeys?.()?.dock ? [["Cycle callout docking", binding("dock")]] : []),
        ["My Ships (Relic Run)", `${keys("▸N")} in Layers`],
      ]),
      shortcuts("Selection & Flight", [
        ["Toggle box selection", binding("box")], ["Add / select burn", binding("burn")],
        ["Clear burn / remove leg", binding("clearBurn")], ["Toggle emergency power", binding("emergency")],
        ["Terminal / evasive manoeuvre", `${binding("terminal")} / ${binding("evasive")}`],
        ["Formation approach", binding("formation")], ["Separate or regroup modules", binding("regroup")],
        ...(shortcutKeys?.()?.laserPick ? [["Pick laser target", binding("laserPick")]] : []),
        ...(shortcutKeys?.()?.weapons ? [
          ["Weapons free / hold", binding("weapons")], ["Open active burn precision", keys("Enter")],
          ["Rendezvous / Transfer modules / Dock &amp; merge", "Orders… or right-click friendly hull"],
          ["Snap burn heading", `${keys("Shift")} + drag`], ["Emergency burn thrust", `${keys("Alt")} + drag`],
          ["Add laser priority", `${keys("Shift")} + target drag`], ["Split stacked arc", `${keys("Alt")} + arc drag or ×N`],
        ] : []),
      ]),
      shortcuts("Overlays & Time", [
        ["Trajectories / orbits", `${binding("paths")} / ${binding("orbits")}`],
        ["Evidence / contact spectra", `${binding("evidence")} / ${binding("spectra")}`],
        ["Selected module arcs", binding("moduleArcs")], ["Cycle delivered threats", binding("threats")],
        ["All contacts (Tactical lab)", keys("K")], ["Step map time", `${keys("[", "]")} or ${keys(",", ".")}`],
        ["Return to NOW", keys("End")],
      ]),
      shortcuts("Adjutant & Editing", [
        ["Speak to Adjutant", `Hold ${keys("V")}`], ["Arrival precision", keys("Shift+V")],
        ["Pick up / drop / cancel", `${keys("Space")} / ${keys("Enter")} / ${keys("Esc")}`],
        ["Undo / redo assembly", `${keys("Ctrl/Cmd+Z")} / ${keys("Ctrl/Cmd+Shift+Z")}`], ["Open context menu", keys("Shift+F10")],
      ]),
    ]) + "<p class='help-rebind'>Rebind in <strong>Menu → Settings</strong> in Relic Run. Map shortcuts require map focus unless the action has its own control.</p>";
    const modules = grid(Object.entries(glyphs).filter(([, g]) => g[3]).map(([kind, g]) =>
      `<section class="help-card help-module"><span class="help-badge">${icon(kind)}</span><div><h3>${g[0]}</h3><p>${g[3]}</p></div></section>`));
    const manual = [
      ["Arrival & Layers", [
        ["Public arcs.", "Blue is your 90° arrival arc; red is the opponent’s zone, not its chosen entry. The map rotates your arc west; precision fields use world bearings."],
        ["Arrival groups.", "One glyph and vector per group; drags move only the highlighted members. Select a member before dragging coincident entries. Split inherits the source group; Detach gives a separate vector; Group selected shares one. Reset to one group is undoable."],
        ["Arrival limits.", "Each group may enter anywhere in the arc at 0–600 km/s (default 240), inward or tangential. Separate entries or lateral offsets if hulls overlap. A hull with No thrust can deploy but cannot burn."],
        ["Plan arrival to orbit.", "Right-click a public body. Least time, Least Δv and Quiet rank geometric candidates; Quiet uses a burn-work proxy weighted toward the opposing public arc, not a sensor model. Deploy commits entry only. With real poses, at most three engine forecasts check impacts and goal completion; valid drafts still need Seal."],
        ["Transit.", "Look through a gate at the same normal-space visual scale without changing selection or orders. Arm the local gate explicitly to cross; 0↔1 and 1↔2 use distinct nodes. Physical ranges, velocity, acceleration and light speed stay local. Historical contacts do not reveal jumps."],
        ["Map navigation.", "Wheel zooms at the pointer; double-click an object to focus it. Follow preserves zoom until you pan. The layer stack counts own hulls, delivered contacts and adjacent gates. Faded layer geometry never intercepts clicks."],
      ]],
      ["Intercepts, Strikes & Combat", [
        ["Intercept.", "Earliest entrance finishes at weapon-range entry, not terminal impact. An estimate’s relative speed is not propulsive Δv."],
        ["Strike.", "Requires live warhead hardware and propulsion, even after separation. Guidance follows the receiving hull’s delivered ranged estimate; missing or more than 180-second-old evidence stops guidance and leaves the hull coasting. Retired IDs may resolve to surviving estimates. Ordinary hull collisions do not cause ship-to-ship damage."],
        ["Read evidence.", "Threat chevrons show the layer and evidence age of delivered ranged estimates. Bearings do not imply range. Each live module emits in its own band: solid glyph means present, dashed means weak; not detected is not absent."],
        ["Conceal or jam.", "Band chips cycle off, conceal and project (up to seven bands). Observer rings use planned settings and public physics, not measured enemy apertures. Active reflections can reveal a concealed hull. Jam raises the in-cone noise floor; close range can burn through, and the jammer’s own band stays visible."],
        ["Capture and extraction.", "Capture arcs show your active work; hover or focus for remaining uninterrupted time. The score shows public totals, not opposing work at the site."],
      ]],
      ["Regrouping & Rendezvous", [
        ["Meet here.", "Select at least two powered same-layer hulls. Each approaches and holds at the fixed point; a body anchors it outside the surface. Drag the diamond to replan; Esc cancels the gesture. Precision sets range, speed, timeout and a separate forecast horizon. Pairwise tolerances do not promise docking."],
        ["Couple first.", "Regroup requires delivered same-layer readiness: ≤1 km and ≤0.1 km/s for 10 continuous seconds. Grey links explain what is missing. Rendezvous and wait, then retry."],
        ["Transfer, separate or dock.", "Drop a module onto a ready partner to transfer, or onto Split to make a new hull. Drop more modules onto that detachment to build it up, or return them to the parent. Drag a detachment heading onto its parent or a sibling to combine their drafts. Drag a physical hull onto a ready partner to stage Dock."],
        ["Order detached hulls this turn.", "Click a hull heading or the split-hull switcher to order it. New hulls inherit motion, not the parent’s flight orders. Give each surviving hull new orders, Continue or Hold before sealing. Undo regroup reverses the latest topology edit."],
        ["Hardware stays with its module.", "Damage, cargo, missions and resources follow hardware. Module status shows numeric HP and cargo; it uses the same draft inventory as the Regroup clusters."],
        ["Keyboard handling.", `Use ${keys("Space")} to pick up, arrows or Tab to choose a destination, ${keys("Enter")} to drop and ${keys("Esc")} to cancel. Fix count reopens an unfinished assembly count.`],
      ]],
      ["Map Time Scrubber", [
        ["View only.", `Drag the bottom rail or step five minutes with ${keys("[", "]")} or ${keys(",", ".")}; hold Shift for one hour. Return with ${keys("End")} or NOW. These keys and Home are reserved.`],
        ["Back and forward.", "Past positions come from locally recorded own boundaries; reload or switch match/side to start a new recording. Future views show public ephemerides, own forecasts and conditional constant-velocity contact estimates. Dotted arcs and ghost rings label arrival epochs or unconfirmed forecast ends."],
        ["Commitment remains live.", "The phase clock, warnings and Seal stay live. Editing returns to NOW. Replay side views orient by earliest available own opening pose; labelled post-match truth keeps neutral orientation."],
      ]],
      ["Patterns & Planning Rules", [
        ["Orders and clocks.", "Every commandable hull needs orders or explicit acknowledgement. Continue remaining preserves missions; Hold idle hulls in reserve marks deliberate reserve without changing flight, systems or clocks. The shorter requested duration wins; delivered encounters or pickups can interrupt."],
        ["Sequence goals.", "Orbit, capture and intercept advance only when their conditions are met. A timeout stops later legs. Each ship has its own thrust and goal clock. Forecasts assume uncontested capture and no target manoeuvres; preview horizon is separate from turn duration."],
        ["Prototypes cannot seal.", "Relay, Guard, Stealth intercept, body Flyby and the joint/split branches of Meet here are sketches. Discard or replace them with supported orders. No shared arrival barrier, scheduled dock or future module split is implied."],
        ["Patterns.", `Use the <a href="strategy-guide.html">Strategy guide</a> for doctrine and pattern planning. Drafts remain editable; normal Seal is still required.`],
        ["Tactical lab.", "The lab runs eight seconds of recon, pauses for orders, then executes to 120 seconds. Playback reveals events as they occur; Skip to result unlocks the debrief."],
      ]],
    ].map(([title, rows]) => `<details class="help-manual"><summary>${title}</summary>${list(rows)}</details>`).join("");
    const panels = [
      ["start", "Quick Start", quickStart], ["shortcuts", "Shortcuts", shortcutPanel],
      ["modules", "Modules & Icons", modules], ["manual", "Field Manual", manual],
    ];
    dialog.innerHTML = `
      <header class="help-header">
        <h2 id="command-reference-title">COMMAND REFERENCE</h2>
        <nav aria-label="Reference links"><a href="spec.html">Full spec</a><a href="strategy-guide.html">Strategy guide</a></nav>
        <form method="dialog"><button class="dialog-close icon-button" aria-label="Close command reference">${icon("close")}</button></form>
      </header>
      <div class="help-tabs" role="tablist" aria-label="Command reference sections">${panels.map(([id, name], i) =>
        `<button type="button" role="tab" id="help-tab-${id}" aria-controls="help-panel-${id}" aria-selected="${i === 0}"
          tabindex="${i === 0 ? 0 : -1}"${i === 0 ? " autofocus" : ""}>${name}</button>`).join("")}</div>
      <div class="help-body">${panels.map(([id, , content], i) =>
        `<div role="tabpanel" id="help-panel-${id}" aria-labelledby="help-tab-${id}" tabindex="0"${i === 0 ? "" : " hidden"}>
          ${content}</div>`).join("")}</div>`;
    const tablist = dialog.querySelector(".help-tabs"), body = dialog.querySelector(".help-body");
    const tabs = [...tablist.children], pages = [...body.children];
    function select(index) {
      tabs.forEach((tab, i) => {
        tab.setAttribute("aria-selected", String(i === index));
        tab.tabIndex = i === index ? 0 : -1;
        pages[i].hidden = i !== index;
      });
      body.scrollTop = 0;
    }
    tablist.addEventListener("click", event => {
      const index = tabs.indexOf(event.target);
      if (index >= 0) select(index);
    });
    tablist.addEventListener("keydown", event => {
      const index = tabs.indexOf(event.target), last = tabs.length - 1;
      if (index < 0) return;
      const next = { ArrowLeft: index === 0 ? last : index - 1, ArrowRight: index === last ? 0 : index + 1,
        Home: 0, End: last }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(next);
      tabs[next].focus();
    });
    dialog.addEventListener("click", event => {
      if (event.target !== dialog) return;
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
    document.body.append(dialog);
    return () => {
      const bindings = shortcutKeys?.();
      for (const kbd of dialog.querySelectorAll("[data-help-key]")) {
        const id = kbd.dataset.helpKey, value = bindings?.[id];
        kbd.textContent = value === "delete" ? "Delete" : value?.toUpperCase() ?? defaults[id];
      }
      select(0);
      dialog.showModal();
    };
  }
  function installHelp(shortcutKeys) {
    document.querySelectorAll("[data-menu-icon]").forEach(el => { el.innerHTML = icon("menu"); el.classList.add("icon-button"); el.dataset.tip = "Menu"; });
    document.querySelectorAll("[data-close-dialog]").forEach(el => {
      if (!el.classList.contains("text-button")) instrumentButton(el, "close", el.getAttribute("aria-label") || "Close");
      el.onclick = () => el.closest("dialog").close();
    });
    document.querySelectorAll("[data-open-dialog]").forEach(el => {
      el.onclick = () => {
        el.closest(".instrument-menu")?.removeAttribute("open");
        document.getElementById(el.dataset.openDialog).showModal();
      };
    });
    const menus = [...document.querySelectorAll(".instrument-menu,.setup-options")];
    menus.forEach(menu => menu.addEventListener("toggle", () => { if (menu.open) hide(); }));
    document.addEventListener("pointerdown", e => { for (const menu of menus) if (menu.open && !menu.contains(e.target)) menu.open = false; });
    document.addEventListener("keydown", e => {
      if (e.key !== "Escape" || e.target.closest("dialog")) return;
      for (const menu of menus) if (menu.open) { menu.open = false; if (menu.contains(document.activeElement)) menu.querySelector("summary").focus(); }
    });
    const tooltip = document.createElement("div"); tooltip.className = "instrument-tooltip"; tooltip.id = "instrument-tip"; tooltip.role = "tooltip"; tooltip.hidden = true; document.body.append(tooltip);
    if (typeof tooltip.showPopover === "function") tooltip.setAttribute("popover", "manual");
    let current = null, description = null, pointerInput = false;
    function hide() {
      if (typeof tooltip.hidePopover === "function" && tooltip.matches(":popover-open")) tooltip.hidePopover();
      if (current) {
        if (description === null) current.removeAttribute("aria-describedby");
        else current.setAttribute("aria-describedby", description);
      }
      current = null; description = null; tooltip.hidden = true;
    }
    function show(el) {
      if (!el?.isConnected || !el.dataset.tip || el.hasAttribute("data-dragging") || !el.getClientRects().length || document.querySelector(".module-ghost") ||
        el.closest(".ship-rail.carrying") && el.matches("[data-vessel]") || el.matches(".vector-readout[aria-expanded=true]") ||
        el.matches("[data-menu-icon]") && el.parentElement.open) return hide();
      if (el.hasAttribute("data-tip-truncated") && ![...el.querySelectorAll(".ship-name,.name-prefix")]
        .some(name => name.scrollWidth > name.clientWidth + 1 || name.scrollHeight > name.clientHeight + 1)) return hide();
      hide(); current = el; description = el.getAttribute("aria-describedby"); tooltip.textContent = el.dataset.tip; tooltip.hidden = false;
      (el.closest("dialog") || document.body).append(tooltip); tooltip.showPopover?.();
      el.setAttribute("aria-describedby", [description, tooltip.id].filter(Boolean).join(" "));
      const anchor = (el.dataset.tipAnchor && el.closest(el.dataset.tipAnchor)) || el.closest("[data-tip-anchor]") || el;
      const r = el.getBoundingClientRect(), a = anchor.getBoundingClientRect();
      const placement = el.closest("[data-tip-placement]")?.dataset.tipPlacement;
      const rail = el.hasAttribute("data-tip-rail") && el.closest(".assembly-field")?.getBoundingClientRect();
      const width = tooltip.offsetWidth, height = tooltip.offsetHeight;
      const clampX = x => Math.max(8, Math.min(innerWidth - width - 8, x));
      const clampY = y => Math.max(8, Math.min(innerHeight - height - 8, y));
      let x = clampX(placement === "side" ? (rail?.right ?? a.right) + 8 : placement === "left" ? a.left - width - 8 : r.left),
        y = placement === "side" || placement === "left" ? clampY((a.top + a.bottom - height) / 2) : placement === "above" ? a.top - height - 8 : r.bottom + 8;
      if (el.closest(".commit-strip")) {
        x = Math.max(8, Math.min(innerWidth - tooltip.offsetWidth - 8, r.right - tooltip.offsetWidth));
        y = r.top - tooltip.offsetHeight - 8;
        const readouts = [...document.querySelectorAll("#objectiveScore,#scale,#turnReview,#saveRecovery")].filter(e => e.getClientRects().length)
          .map(e => e.getBoundingClientRect()).sort((a, b) => b.bottom - a.bottom);
        for (const readout of readouts) if (x < readout.right + 8 && x + tooltip.offsetWidth > readout.left - 8 &&
          y < readout.bottom + 8 && y + tooltip.offsetHeight > readout.top - 8)
          y = readout.top - tooltip.offsetHeight - 8;
      }
      const mapControl = el.closest("#shipCommandCallout,#planning,#moduleArcHandles,#targetParameter");
      const avoidsRoute = mapControl && window.__systemUI?.mapRouteClearance?.();
      const avoid = [a, ...(mapControl ?
        [...hudObstacles(), ...(window.__systemUI?.mapOverlayObstacles?.(el) ?? []),
          ...[...document.querySelectorAll(".adjutant-control-ping > span")].filter(tag => tag.checkVisibility({ visibilityProperty: true }))
            .map(tag => tag.getBoundingClientRect())] : []),
        ...(el.dataset.tipAvoid ? [...document.querySelectorAll(el.dataset.tipAvoid)]
        .filter(e => e.checkVisibility()).map(e => e.getBoundingClientRect()) : [])];
      const xs = new Set([clampX(x)]), ys = new Set([clampY(y)]);
      for (const p of avoid) {
        xs.add(clampX(p.right + 8)); xs.add(clampX(p.left - width - 8));
        ys.add(clampY(p.bottom + 8)); ys.add(clampY(p.top - height - 8));
      }
      let best, distance = Infinity, gap = Infinity;
      for (const left of xs) for (const top of ys) {
        const d = Math.hypot(left - x, top - y);
        const g = placement === "side" ? Math.hypot(Math.max(0, a.left - left - width, left - a.right),
          Math.max(0, a.top - top - height, top - a.bottom)) : 0;
        if (rail && left < rail.right || g > gap || (g === gap && d >= distance) ||
            avoidsRoute && !avoidsRoute(left, top, width, height) ||
            avoid.some(p => left + width > p.left && left < p.right && top + height > p.top && top < p.bottom)) continue;
        best = { left, top }; distance = d; gap = g;
      }
      if (best) placeFloating(tooltip, best.left, best.top); else hide();
    }
    document.addEventListener("pointerover", e => {
      show(e.target.closest("[data-tip]"));
    });
    document.addEventListener("focusin", e => { if (!pointerInput) show(e.target.closest("[data-tip]")); });
    document.addEventListener("tactical-dismiss-tooltip", hide);
    document.addEventListener("instrument-tooltip-show", e => show(e.detail));
    document.addEventListener("instrument-tooltip-sync", e => {
      if (current !== e.detail) return;
      description = current.getAttribute("aria-describedby")?.split(/\s+/).filter(id => id !== tooltip.id).join(" ") || null;
      show(current.matches("[data-tip]") ? current : null);
    });
    document.addEventListener("pointerdown", e => {
      pointerInput = true;
      const disabled = e.target.closest('[aria-disabled="true"][data-tip]');
      disabled ? show(disabled) : hide();
    }, true);
    for (const type of ["pointerup", "pointercancel"]) document.addEventListener(type, () => { setTimeout(() => { pointerInput = false; }, 0); });
    document.addEventListener("focusout", hide);
    document.addEventListener("keydown", e => { pointerInput = false; if (e.key === "Escape") hide(); }, true);
    const openReference = commandReference(shortcutKeys);
    document.querySelectorAll("[data-glossary]").forEach(b => {
      if (!b.closest(".menu-content")) instrumentButton(b, "help", "Help & shortcuts");
      b.onclick = () => { b.closest(".instrument-menu")?.removeAttribute("open"); hide(); openReference(); };
    });
  }
  function segmentIntersectsRect(a, b, r, pad = 8) {
    let start = 0, end = 1;
    for (const [axis, low, high] of [["x", r.left - pad, r.right + pad], ["y", r.top - pad, r.bottom + pad]]) {
      const d = b[axis] - a[axis];
      if (Math.abs(d) < 1e-9) { if (a[axis] < low || a[axis] > high) return false; }
      else {
        const x = (low - a[axis]) / d, y = (high - a[axis]) / d;
        start = Math.max(start, Math.min(x, y)); end = Math.min(end, Math.max(x, y));
        if (start > end) return false;
      }
    }
    return true;
  }
  const mapLabelSlots = [-18, 12];
  const evidenceSlots = [42, 66, 18, -57, -81, -33];
  for (let dy = 24; dy <= 192; dy += 12) mapLabelSlots.push(-dy, dy);
  const mapLabelNearLimit = 84;
  const mapLabelNearSlots = mapLabelSlots.filter(dy => Math.abs(dy) <= mapLabelNearLimit);
  const mapLabelFarSlots = mapLabelSlots.slice(mapLabelNearSlots.length);
  const nearbyMapLabelSlots = new Map(mapLabelNearSlots.filter(dy => Math.abs(dy) <= 48).map(dy =>
    [dy, mapLabelNearSlots.slice().sort((a, b) => Math.abs(a - dy) - Math.abs(b - dy))]));
  function compareMapLabels(a, b) {
    return b.priority - a.priority || (a.labelKey < b.labelKey ? -1 : a.labelKey > b.labelKey ? 1 : 0);
  }
  function mapLabelOccurrenceKey(labelKey, seenKeys) {
    const occurrence = (seenKeys.get(labelKey) ?? 0) + 1;
    seenKeys.set(labelKey, occurrence);
    // Double literal hashes so authored keys cannot collide with generated suffixes.
    const base = labelKey.replaceAll("#", "##");
    return occurrence === 1 ? base : `${base}#${occurrence}`;
  }
  function placeMapLabel(label, w, viewport, occupied, segments, previous) {
    const h = 15, anchor = label.x;
    if (label.y < 36 || label.y > viewport.height - 6) return null;
    function trySlot(x, dy, side) {
      if (x === null) return null;
      const y = Math.round(label.y + dy);
      if (y < 45 || y + 22 > viewport.height) return null;
      for (const p of occupied)
        if (x < p.x + p.w && x + w > p.x && y < p.y + p.h && y + h > p.y) return null;
      if (segments.length) {
        const rect = { left: x, top: y, right: x + w, bottom: y + h };
        for (const [a, b] of segments) if (segmentIntersectsRect(a, b, rect, 3)) return null;
      }
      return { x, y, w, h, side, dy };
    }
    function leftEdge(side, gap) {
      const wanted = side === 1 ? anchor + gap : anchor - w - gap;
      const x = Math.round(label.fit && anchor >= 0 && anchor <= viewport.width
        ? Math.max(8, Math.min(viewport.width - w - 8, wanted)) : wanted);
      // Fitting to the viewport must not move a label through its anchor.
      if (x < 0 || x + w > viewport.width || (side === 1 ? x - anchor : anchor - x - w) < 8) return null;
      return x;
    }
    const rn = leftEdge(1, 15), ln = leftEdge(-1, 15), rf = leftEdge(1, 28), lf = leftEdge(-1, 28);
    function trySide(side, slots, retainedDy) {
      const near = side === 1 ? rn : ln, far = side === 1 ? rf : lf;
      if (near === null && far === null) return null;
      if (retainedDy !== undefined) {
        const r = trySlot(near, retainedDy, side) || (far !== near && trySlot(far, retainedDy, side));
        if (r) return r;
      }
      for (const dy of slots) {
        if (dy === retainedDy) continue;
        const r = trySlot(near, dy, side) || (far !== near && trySlot(far, dy, side));
        if (r) return r;
      }
      return null;
    }
    if (label.evidence) {
      const first = previous?.side || (label.crossFix ? -1 : 1);
      const gap = Math.max(52, (label.markRadius || 0) + 24);
      for (const side of [first, -first]) {
        const x = leftEdge(side, gap);
        for (const d of evidenceSlots) {
          const r = trySlot(x, side === 1 ? d : -d - h, side);
          if (r) return r;
        }
        // Keep a moving caption on its side when only the wide fan is blocked.
        if (side === previous?.side) {
          const r = trySide(side, mapLabelSlots, previous.dy);
          if (r) return r;
        }
      }
    }
    if (previous?.side) {
      const { side, dy } = previous;
      const r = trySide(side, nearbyMapLabelSlots.get(dy) ?? mapLabelNearSlots) ||
        trySide(-side, mapLabelNearSlots) ||
        trySide(side, mapLabelFarSlots, Math.abs(dy) > mapLabelNearLimit ? dy : undefined) ||
        trySide(-side, mapLabelFarSlots);
      if (r) return r;
    } else if (rn !== null || ln !== null || rf !== null || lf !== null) {
      for (const dy of mapLabelSlots) {
        const r = trySlot(rn, dy, 1) || trySlot(ln, dy, -1) ||
          (rf !== rn && trySlot(rf, dy, 1)) || (lf !== ln && trySlot(lf, dy, -1));
        if (r) return r;
      }
    }
    if (label.fit && w <= viewport.width - 16) {
      const x = Math.max(8, Math.min(viewport.width - w - 8, Math.round(anchor - w / 2)));
      for (const dy of mapLabelSlots) {
        const r = trySlot(x, dy, 0);
        if (r) return r;
      }
    }
    return null;
  }
  function mapLabelLeader(ctx, r) {
    const x = Math.max(r.x, Math.min(r.x + r.w, r.anchorX));
    const y = Math.max(r.y, Math.min(r.y + r.h, r.anchorY));
    const dx = x - r.anchorX, dy = y - r.anchorY;
    const inset = r.markRadius ? Math.min(1, r.markRadius / Math.hypot(dx, dy)) : 0;
    ctx.strokeStyle = r.color.slice(0, 7) + (r.evidence ? "ae" : "66");
    ctx.beginPath(); ctx.moveTo(r.anchorX + inset * dx, r.anchorY + inset * dy);
    ctx.lineTo(x, y); ctx.stroke();
  }
  function placeOverlay({ width, height, x, y, protectedRects = [], obstacles = [], anchorRects = protectedRects, nearAnchor = false, hardObstacles = [], fits }) {
    const clamp = ([left, top]) => ({ left: Math.max(8, Math.min(innerWidth - width - 8, left)), top: Math.max(8, Math.min(innerHeight - height - 8, top)) });
    const overlap = (p, r) => Math.max(0, Math.min(p.left + width, r.right) - Math.max(p.left, r.left)) *
      Math.max(0, Math.min(p.top + height, r.bottom) - Math.max(p.top, r.top));
    const bounds = anchorRects.length ? {
      left: Math.min(...anchorRects.map(r => r.left)), right: Math.max(...anchorRects.map(r => r.right)),
      top: Math.min(...anchorRects.map(r => r.top)), bottom: Math.max(...anchorRects.map(r => r.bottom)),
    } : { left: x - 16, right: x + 16, top: y - 16, bottom: y + 16 };
    const sides = [
      { space: innerWidth - bounds.right, points: [[bounds.right + 16, y - 24], [bounds.right + 16, bounds.top - height - 16]] },
      { space: bounds.left, points: [[bounds.left - width - 16, y - 24], [bounds.left - width - 16, bounds.top - height - 16]] },
      { space: innerHeight - bounds.bottom, points: [[x - width / 2, bounds.bottom + 16]] },
      { space: bounds.top, points: [[x - width / 2, bounds.top - height - 16]] },
    ].sort((a, b) => b.space - a.space);
    const clearance = [...protectedRects, ...obstacles].filter(r => r.right > 0 && r.left < innerWidth && r.bottom > 0 && r.top < innerHeight)
      .flatMap(r => [[r.left - width - 16, y - 24], [r.right + 16, y - 24],
        [x - width / 2, r.top - height - 16], [x - width / 2, r.bottom + 16]].map(clamp))
      .sort((a, b) => Math.abs(a.left + width / 2 - x) + Math.abs(a.top + height / 2 - y) -
        Math.abs(b.left + width / 2 - x) - Math.abs(b.top + height / 2 - y));
    const aligned = nearAnchor ? [0.2, 0.8].flatMap(f => [
      [x - width * f, bounds.top - height - 16], [x - width * f, bounds.bottom + 16],
      [bounds.left - width - 16, y - height * f], [bounds.right + 16, y - height * f],
    ].map(clamp)) : [];
    const positions = [...sides.flatMap(s => s.points.map(clamp)), ...aligned, ...clearance];
    if (hardObstacles.length) {
      const xs = new Set(positions.map(p => p.left)), ys = new Set(positions.map(p => p.top));
      for (const r of hardObstacles) {
        xs.add(clamp([r.left - width - 8, 0]).left); xs.add(clamp([r.right + 8, 0]).left);
        ys.add(clamp([0, r.top - height - 8]).top); ys.add(clamp([0, r.bottom + 8]).top);
      }
      for (const left of xs) for (const top of ys) positions.push({ left, top });
    }
    const gap = p => Math.hypot(Math.max(0, bounds.left - p.left - width, p.left - bounds.right),
      Math.max(0, bounds.top - p.top - height, p.top - bounds.bottom));
    return positions.filter(p => hardObstacles.every(r => !overlap(p, r)) && (!fits || fits(p))).map((p, index) => ({ ...p, score: protectedRects.reduce((n, r) => n + overlap(p, r), 0) * 10000 +
      obstacles.reduce((n, r) => n + overlap(p, r), 0) * 10 + (nearAnchor ? gap(p) + index * 0.01 : index) }))
      .sort((a, b) => a.score - b.score)[0];
  }
  function contextMenu({ parent = document.body, returnFocus, onVisibilityChange } = {}) {
    const element = document.createElement("div");
    element.className = "holo-context-menu"; element.hidden = true; element.dataset.hudObstacle = "";
    element.setAttribute("aria-label", "Target commands");
    parent.append(element);
    let restore, detail, detailFor, dismiss, items = [];
    function close(focus = true, activated = false) {
      if (element.hidden) return;
      element.hidden = true; element.removeAttribute("role");
      if (!activated) dismiss?.();
      dismiss = null;
      if (focus) restore?.focus({ preventScroll: true });
      onVisibilityChange?.();
    }
    function open({ x, y, title, summary, actions, obstacles = [], protectedRects = [], focusReturn = returnFocus, onDismiss }) {
      dismiss = onDismiss;
      restore = focusReturn || document.activeElement; items = actions; element.role = "menu"; element.hidden = false;
      element.innerHTML = `<strong>${escape(title)}</strong>` +
        actions.map((a, i) => (a.section ? `<span class="menu-section" role="presentation">${escape(a.section)}</span>` : "") +
          `<button type="button" role="menuitem" data-context-action="${escape(a.id)}" data-index="${i}" ${a.disabled ? `aria-disabled="true" aria-description="${escape(a.hint || a.summary || "")}"` : ""} title="${escape(a.hint || a.label)}">${icon(a.glyph || "waypoint")}<span>${escape(a.label)}</span><kbd>${escape(a.key || "")}</kbd></button>`).join("") +
        '<small class="menu-detail"></small><small class="menu-keys">↑↓ choose · Enter · Esc</small>';
      detail = element.querySelector(".menu-detail");
      detailFor = item => item?.summary || item?.hint || summary || "";
      let height = 0;
      for (const text of new Set([detailFor(), ...actions.map(detailFor)])) {
        detail.textContent = text;
        height = Math.max(height, Math.ceil(detail.getBoundingClientRect().height));
      }
      detail.style.height = `${height}px`;
      detail.textContent = detailFor(actions[0]);
      const r = element.getBoundingClientRect();
      const p = placeOverlay({ width: r.width, height: r.height, x, y, obstacles,
        protectedRects: [{ left: x - 16, right: x + 16, top: y - 16, bottom: y + 16 }, ...protectedRects] });
      element.style.left = `${p.left}px`; element.style.top = `${p.top}px`;
      element.querySelector("button")?.focus({ preventScroll: true });
      onVisibilityChange?.();
    }
    function activate(button, event) {
      if (!button || button.getAttribute("aria-disabled") === "true") return;
      const action = items[Number(button.dataset.index)]; close(true, true); action.run(event);
    }
    element.onclick = e => activate(e.target.closest("button"), e);
    const describe = e => {
      const button = e.target.closest("[data-context-action]");
      if (!button) return;
      const description = detailFor(items[Number(button.dataset.index)]);
      if (detail.textContent === description) return;
      detail.textContent = description;
      detail.scrollTo(0, 0);
    };
    element.addEventListener("focusin", describe); element.addEventListener("pointerover", describe);
    element.onkeydown = e => {
      const buttons = [...element.querySelectorAll("button")], i = buttons.indexOf(document.activeElement);
      if (e.key === "Escape" || e.key === "Tab") close();
      else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
        buttons[e.key === "Home" ? 0 : e.key === "End" ? buttons.length - 1 : (i + (e.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      } else if (e.key === "Enter" || e.key === " ") activate(document.activeElement, e);
      else {
        const action = items.find(a => a.key?.toLowerCase() === e.key.toLowerCase());
        if (!action || action.disabled) return;
        close(true, true); action.run();
      }
      e.preventDefault(); e.stopPropagation();
    };
    const outside = e => {
      if (!element.hidden && !element.contains(e.target)) { close(); e.preventDefault(); e.stopPropagation(); }
    };
    document.addEventListener("pointerdown", outside, true);
    return { element, open, close, destroy() { close(false); element.remove(); document.removeEventListener("pointerdown", outside, true); } };
  }
  function shipGlyph(center, heading) {
    const c = Math.cos(heading), s = Math.sin(heading);
    // The notched polygon's area centroid is exactly (0, 0).
    return [[8, 0], [-5, -4], [-3, 0], [-5, 4]].map(([x, y]) =>
      ({ x: center.x + x * c - y * s, y: center.y + x * s + y * c }));
  }
  function surfaceLossMark(ctx, point) {
    ctx.save(); ctx.strokeStyle = "#ff7854"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(point.x - 5, point.y - 5); ctx.lineTo(point.x + 5, point.y + 5);
    ctx.moveTo(point.x + 5, point.y - 5); ctx.lineTo(point.x - 5, point.y + 5); ctx.stroke(); ctx.restore();
  }
  function impactConsentControl(button, { point, body, pressed, reasons, activate, obstacles }) {
    button.hidden = !point;
    if (!point) return;
    button.textContent = `Allow impact · ${body}`;
    button.setAttribute("aria-pressed", String(pressed));
    button.dataset.tip = "This leg only. The first surface hit destroys the hull; impact does not trigger a blast. Seal to commit.";
    controlAvailability(button, reasons);
    button.onclick = activate;
    if (document.activeElement === button) return;
    const { width, height } = button.getBoundingClientRect();
    const pos = placeOverlay({ width, height, x: point.x + 14, y: point.y + 14, obstacles,
      protectedRects: [{ left: point.x - 10, right: point.x + 10, top: point.y - 10, bottom: point.y + 10 }],
      nearAnchor: true });
    if (pos) { button.style.left = `${pos.left}px`; button.style.top = `${pos.top}px`; }
  }
  function arrivalGeometry(group, arrival, project, rotation) {
    const anchor = project({ x: arrival.radius * Math.cos(group.entryBearing),
      y: arrival.radius * Math.sin(group.entryBearing), layer: arrival.layer });
    const heading = -group.heading - rotation;
    const length = 60 + 100 * Math.sqrt(Math.max(0, Math.min(1, group.speed / arrival.maxSpeed)));
    return { anchor, glyph: shipGlyph(anchor, heading),
      end: { x: anchor.x + Math.cos(heading) * length, y: anchor.y + Math.sin(heading) * length } };
  }
  const timeProjection = (() => {
    function bodyPose(bodies, id, time) {
      const body = bodies.find(b => b.id === id);
      if (!body) return null;
      if (!body.parentId) return { x: 0, y: 0, vx: 0, vy: 0, layer: 0 };
      const parent = bodyPose(bodies, body.parentId, time);
      const n = 2 * Math.PI / body.period * body.direction, a = body.phase + n * time;
      return { x: parent.x + body.orbitRadius * Math.cos(a), y: parent.y + body.orbitRadius * Math.sin(a),
        vx: parent.vx - body.orbitRadius * n * Math.sin(a), vy: parent.vy + body.orbitRadius * n * Math.cos(a), layer: 0 };
    }
    function bodyArc(bodies, id, now, horizon, pixelScale) {
      let body = bodies.find(b => b.id === id), speed = 0, angularRate = 0;
      if (!body || !Number.isFinite(horizon) || horizon < 0) return [];
      // Ancestor motion contributes to a moon's inertial path; phase sampling also prevents aliasing full revolutions.
      while (body?.parentId) {
        const rate = 2 * Math.PI / body.period;
        speed += body.orbitRadius * rate; angularRate = Math.max(angularRate, rate);
        body = bodies.find(b => b.id === body.parentId);
      }
      const samples = Math.max(1, Math.min(4096, Math.ceil(Math.max(
        speed * horizon * Math.max(0, pixelScale) / 6, angularRate * horizon / .12))));
      return Array.from({ length: samples + 1 }, (_, i) => {
        const time = now + horizon * i / samples;
        return { ...bodyPose(bodies, id, time), time };
      });
    }
    const tag = seconds => {
      const minutes = Math.floor(Math.abs(seconds) / 60);
      if (!minutes && seconds) return `T${seconds < 0 ? "−" : "+"}${Math.max(1, Math.round(Math.abs(seconds)))}s`;
      return `T${seconds < 0 ? "−" : "+"}${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
    };
    const samePerspective = (a, b) => !!a && !!b && typeof a.side === "string" &&
      a.matchId === b.matchId && a.side === b.side;
    function record(history, view) {
      if (!samePerspective(history[0], view)) history.length = 0;
      if (history.at(-1)?.time === view.time) history.pop();
      // Only delivered boundary observations are retained; never world/replay truth.
      history.push(structuredClone({ matchId: view.matchId, side: view.side, time: view.time, own: view.own,
        contacts: view.contacts, relic: view.relic, objectives: view.objectives }));
    }
    function at(history, now, time) {
      if (time >= now.time) {
        const dt = time - now.time;
        return { ...now, time, contacts: now.contacts.map(c => {
          if (c.kind !== "track" || !Number.isFinite(c.vx) || !Number.isFinite(c.vy)) return c;
          const age = Math.max(0, time - (c.epoch ?? now.time));
          return { ...c, x: c.x + c.vx * age, y: c.y + c.vy * age,
            positionSigma: (c.positionSigma || 0) + age * Math.max(.001, c.velocitySigma ?? Math.max(1, Math.hypot(c.vx, c.vy) * .1)), projected: dt > 0 };
        }) };
      }
      const sample = history.findLast(s => samePerspective(s, now) && s.time <= time);
      return sample ? { ...sample, requestedTime: time } : { time, own: [], contacts: [], relic: null };
    }
    function track(history, id, time, now) {
      const points = new Map();
      for (const sample of history.filter(s => samePerspective(s, now) && s.time <= time)) {
        const ship = sample.own.find(s => s.id === id);
        if (!ship) continue;
        for (const p of [...(ship.trail || []), { time: sample.time, x: ship.x, y: ship.y,
          layer: ship.layer, segment: ship.layerSegment ?? 0 }]) {
          if (p.time > sample.time || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
          points.set(`${p.time}:${p.layer ?? 0}:${p.segment ?? 0}`, { time: p.time, x: p.x, y: p.y,
            layer: p.layer ?? 0, segment: p.segment ?? 0 });
        }
      }
      return [...points.values()].sort((a, b) => a.time - b.time);
    }
    function pointAt(path, time) {
      const points = path?.points || [];
      if (!points.length || time < points[0].time || time > points.at(-1).time) return null;
      for (let i = points.length - 1; i >= 0; i--) {
        const a = points[i], b = points[i + 1];
        if (a.time > time) continue;
        if (!b || a.time === time || a.layer !== b.layer || a.segment !== b.segment) return { ...a };
        const f = (time - a.time) / (b.time - a.time);
        return { ...a, time, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
      }
      return null;
    }
    function arrivals(path, flight, bodies, now) {
      const legs = flight?.mode === "sequence" ? flight.legs : flight ? [flight] : [];
      return legs.flatMap((leg, index) => {
        if (!leg.bodyId || !bodies.some(b => b.id === leg.bodyId)) return [];
        const transition = path.transitions?.find(t => t.index === index && t.time >= now);
        const geometry = leg.mode === "capture" && index === legs.length - 1 && legs.filter(l => l.mode === "capture").length === 1 ?
          path.milestones?.captureGeometryAt : null;
        const endpoint = path.points?.findLast(p => (p.legIndex ?? 0) === index);
        const time = transition?.time ?? geometry ?? endpoint?.time;
        if (!Number.isFinite(time) || time < now) return [];
        return [{ bodyId: leg.bodyId, time, pose: bodyPose(bodies, leg.bodyId, time), end: pointAt(path, time), index,
          confirmed: !!transition, geometry: Number.isFinite(geometry) }];
      });
    }
    return { bodyPose, bodyArc, tag, samePerspective, record, at, track, pointAt, arrivals };
  })();
  function timeScrubber(parent, change, onPlay, onFrame) {
    const element = document.createElement("section");
    element.id = "timeScrubber"; element.className = "time-scrubber"; element.hidden = true; element.dataset.hudObstacle = "";
    element.setAttribute("aria-label", "View-only map time");
    element.innerHTML = `<div class="time-heading"><output id="timeReadout" tabindex="0" aria-live="polite">NOW</output><div class="time-controls"><button type="button" id="timeFrame" hidden title="Frame recorded own hulls and delivered ranged contacts at this epoch">Frame</button><button type="button" id="timePlay" hidden title="Replay turn (Space while focused)">▶</button><button type="button" id="timeNow" title="Return map to NOW (End)">NOW</button></div></div>
      <div class="time-rail"><div class="time-window"></div><div class="time-ticks"></div><input id="mapTime" type="range" aria-label="View-only map time; brackets step, End returns to NOW" step="1"></div>
      <div class="time-extents"><span class="time-past"></span><span class="time-future"></span></div>`;
    parent.append(element);
    const input = element.querySelector("input"), output = element.querySelector("output");
    const frameBtn = element.querySelector("#timeFrame"), playBtn = element.querySelector("#timePlay"), nowBtn = element.querySelector("#timeNow");
    const windowBar = element.querySelector(".time-window"), tickRail = element.querySelector(".time-ticks");
    const pastLabel = element.querySelector(".time-past"), futureLabel = element.querySelector(".time-future");
    let previous;
    if (frameBtn) frameBtn.onclick = () => onFrame?.();
    const help = "View only · [ / ] or , / . step 5 minutes; Shift steps 1 hour; End returns to NOW. Green bracket: requested turn upper bound; end cap: forecast horizon; amber ticks: leg/burn boundaries; crimson/gold ticks: own combat events; magenta diamonds: delivered range fixes. Uses own trails, own recorded boundaries, and own-perspective turn playback where available; never reveals hidden opponent truth.";
    input.title = help;
    output.dataset.tip = output.title = help;
    input.oninput = () => change(Number(input.value));
    nowBtn.onclick = () => change(null);
    playBtn.onclick = () => onPlay?.();
    windowBar.title = "Requested turn window (upper bound)";
    return { element, update({ min, max, now, time, text, ticks, turn, past, future, canPlay = false, playing = false }) {
      if (min !== previous?.min) input.min = min;
      if (max !== previous?.max) input.max = max;
      if (Number(input.value) !== time) input.value = time;
      if (text !== previous?.text) { input.setAttribute("aria-valuetext", text); output.textContent = text; }
      const historical = time < now;
      if (frameBtn && historical !== previous?.historical) frameBtn.hidden = !onFrame || !historical;
      if (canPlay !== previous?.canPlay) playBtn.hidden = !onPlay || !canPlay;
      if (playing !== previous?.playing) {
        playBtn.textContent = playing ? "❚❚" : "▶";
        playBtn.setAttribute("aria-pressed", String(playing));
        playBtn.setAttribute("aria-label", playing ? "Pause turn playback" : "Replay turn");
        playBtn.title = playing ? "Pause turn playback" : "Replay recent turn";
      }
      const extentChanged = min !== previous?.min || max !== previous?.max || now !== previous?.now || turn !== previous?.turn;
      if (extentChanged || ticks.length !== previous.ticks.length || ticks.some((tick, i) => {
        const old = previous.ticks[i];
        return old.time !== tick.time || old.label !== tick.label || old.kind !== tick.kind;
      })) {
        const percent = value => Math.max(0, Math.min(100, (value - min) / Math.max(1, max - min) * 100));
        if (extentChanged) {
          windowBar.style.left = `${percent(now)}%`;
          windowBar.style.width = `${percent(now + turn) - percent(now)}%`;
        }
        tickRail.innerHTML = [{ time: now, label: "NOW", kind: "now" },
          { time: now + turn, label: "Requested turn upper bound", kind: "turn" },
          { time: max, label: "Forecast horizon", kind: "horizon" }, ...ticks].filter(t => t.time >= min && t.time <= max).map(t =>
          `<i class="${escape(t.kind || "leg")}" style="left:${percent(t.time)}%" title="${escape(t.label)}"></i>`).join("");
      }
      if (past !== previous?.past) pastLabel.textContent = past;
      if (future !== previous?.future) futureLabel.textContent = future;
      previous = { min, max, now, text, ticks, turn, past, future, canPlay, playing, historical };
    } };
  }
  function orderAcknowledgements(counter, action, ships, reasons = [], compact = false, disposition) {
    const count = ships?.length ?? 0;
    counter.innerHTML = compact && !ships ? '<span aria-hidden="true">—</span><span class="sr-only">Live orders unavailable</span>' : compact ? count ?
      `<span class="hud-count" aria-hidden="true">${count} <span>awaiting</span></span><span class="sr-only">${count} ship${count === 1 ? "" : "s"} awaiting orders</span>` :
      `${disposition ? `<span class="hud-count" aria-hidden="true">${escape(disposition)}</span>` : icon("orders-ready")}<span class="sr-only">All ships addressed</span>` : count ?
      `${count}<span class="sr-only"> ship${count === 1 ? "" : "s"}</span> awaiting<span class="sr-only"> orders</span>` :
      '<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L19 7"/></svg><span class="sr-only">All ships addressed</span>';
    if (compact) {
      counter.dataset.signal = !ships ? "off" : count ? "attention" : "ready";
      action.dataset.signal = count ? "attention" : "off";
    }
    controlAvailability(counter, [...(compact ? reasons : []), ships && !count &&
      "All commandable ships have orders or explicit continue/hold acknowledgements."].filter(Boolean));
    counter.dataset.tip = [...(compact ? reasons : []), count ? `Focus next ship awaiting orders:\n${ships.map(ship =>
      `${ship.shipId} · ${ship.mode} · ${ship.progress} · L${ship.layer}`).join("\n")}` : ships && "All ships addressed"].filter(Boolean).join("\n");
    controlAvailability(action, [...reasons, ships && !count && "No ships await orders."].filter(Boolean));
    action.dataset.tip = [...reasons, count ? `Continue remaining · keeps standing orders and mission clocks. Does not seal or advance time.\n${ships.map(ship => ship.shipId).join(", ")}` :
      ships && "No ships await orders."].filter(Boolean).join("\n");
    for (const control of [counter, action])
      control.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { bubbles: true, detail: control }));
  }
  function idleContinuations(counter, action, coverage, reasons = [], compact = false) {
    const ships = coverage.idleContinued, count = ships.length;
    // Keep a focused acknowledgement reachable after it clears the warning.
    const focused = [counter, action].includes(counter.ownerDocument.activeElement);
    counter.hidden = !count && !focused;
    if (compact) action.dataset.signal = count ? "attention" : "off";
    else action.hidden = counter.hidden;
    counter.textContent = count ? `${count} idle continuation${count === 1 ? "" : "s"}` : "Idle reserve acknowledged";
    counter.dataset.tip = count ? `IDLE_CONTINUE · non-blocking\n${ships.slice(0, 8).map(ship =>
      `${ship.shipId} · ${ship.idleSeconds === null ? "idle start unknown" : `idle ${Math.floor(ship.idleSeconds)} s`}` +
      ` · ${Object.entries(ship.capabilities).map(([type, n]) => `${n} ${type}`).join(", ") || "no operational hardware"}`).join("\n")}` +
      (count > 8 ? `\n+${count - 8} more · select this warning to cycle all ${count} hulls.` : "") +
      "\nFocus an idle hull to assign formation, escort, intercept, orbit or sensors; or explicitly hold it in reserve." : "Deliberate reserve; standing orders and clocks preserved.";
    controlAvailability(counter, [!count && "No unacknowledged idle continuations."].filter(Boolean));
    controlAvailability(action, [...reasons, !count && "No unacknowledged idle continuations."].filter(Boolean));
    if (!compact) action.innerHTML = `${icon("hold-reserve")}<span>Hold idle</span>`;
    action.dataset.tip = [...reasons, ...(compact ? [count ?
      `Hold idle hulls in reserve · Shift-click to focus\n${counter.dataset.tip}` : "No unacknowledged idle continuations."] :
      ["Hold these idle hulls in reserve for this decision; preserve standing orders and clocks."])].join("\n");
    for (const control of [counter, action])
      control.dispatchEvent(new CustomEvent("instrument-tooltip-sync", { bubbles: true, detail: control }));
  }
  const fireContactId = /\bcontact-([ab])-(?:training-)?(\d+-\d+)\b/gi;
  const humanFireContact = (id, side, suffix) => `Contact ${side.toUpperCase()}-${suffix}`;
  function humanizeFireSummary({ summary: raw, reason, contactId }, policy) {
    if (reason === "own-active-shield") return "Own shield blocks laser — sync shield to laser or re-face";
    if (reason === "hit-probability-floor" || /hit probability is below the fire-policy floor/i.test(raw || "")) {
      const contact = String(contactId || String(raw || "").match(fireContactId)?.[0] || "").replace(fireContactId, humanFireContact);
      const standard = policy === "standard";
      const scope = standard ? " (Standard policy)" : policy === "eliminate" ? " (Eliminate policy)" : "";
      return `${contact || "Target"} fix too imprecise to fire${scope} — close range or cue active sensor${standard ? "; Eliminate allows speculative fire" : ""}`;
    }
    if (!raw || typeof raw !== "string") return "";
    const fmtClock = sec => {
      const s = Math.max(0, Math.round(Number(sec)));
      const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
      return `${h}h ${m}m ${r}s`;
    };
    if (reason === "bearing-only-no-range") {
      const rad = /(-?\d+(?:\.\d+)?)\s*rad/i.exec(raw);
      const deg = rad ? `${Math.round((((Number(rad[1]) * 180 / Math.PI) % 360) + 360) % 360)}°` : "";
      const at = /\bt=(\d+(?:\.\d+)?)/.exec(raw);
      const clock = at ? ` · ${fmtClock(at[1])}` : "";
      return `No ranged target · bearing-only signal${deg ? ` (${deg})` : ""}${clock} — cue active sensor or triangulate`;
    }
    return raw
      .replace(/(-?\d+(?:\.\d+)?)\s*rad\b/gi, (_, r) => `${Math.round((((Number(r) * 180 / Math.PI) % 360) + 360) % 360)}°`)
      .replace(fireContactId, humanFireContact)
      .replace(/\bfrom\s+[ab]-\d+\s+at\s+t=(\d+(?:\.\d+)?)/gi, (_, s) => `at ${fmtClock(s)}`)
      .replace(/\bt=(\d+(?:\.\d+)?)\b/gi, (_, s) => fmtClock(s));
  }
  function fireControlReadout(status, { limit = 2 } = {}) {
    const round = n => Number.isFinite(n) ? Math.round(n) : "?";
    const fmtAge = n => Number.isFinite(n) ? `age ${Math.round(n)} s` : "age unknown";
    const fmtContact = id => String(id || "")
      .replace(fireContactId, humanFireContact)
      .replace(/^trk-([a-z0-9-]+)$/i, (_, s) => "Track " + s.replace(/^[a-z]/, ch => ch.toUpperCase()));
    const targets = status.targets || [];
    const bearingOnly = status.blocker?.reason === "bearing-only-no-range";
    const policies = new Set((status.standing || []).filter(i => i.enabled !== false).map(i => i.firePolicy || "standard"));
    const policy = policies.size === 1 ? policies.values().next().value :
      targets.find(t => t.contactId === status.blocker?.contactId)?.firePolicy;
    const summary = status.blocker && humanizeFireSummary(status.blocker, policy || (policies.size ? null : "standard"));
    const lines = status.blocker ? [
      `${bearingOnly ? "" : "Blocker · "}${summary}`
    ] : [];
    if (status.flightTarget?.sameAsFired === false) lines.push(`Flight target ${fmtContact(status.flightTarget.contactId)} is not the fired-on track`);
    if (status.aliases) lines.push(`Aliases · ${Object.entries(status.aliases).map(([from, to]) => `${fmtContact(from)} = ${fmtContact(to)}`).join(", ")}`);
    lines.push(...targets.slice(0, limit).map(t => {
      const reason = t.blocker ? `blocked: ${t.blocker.name}` :
        t.withheld?.["own-active-shield"] ? "own shield blocking" :
        t.reach?.shortfallKm > 0 ? `reach −${round(t.reach.shortfallKm)} km` :
        t.withheld?.["max-evidence-age"] ? "age stop" :
        t.allEvaluationsRejected ? (t.withheld?.["hit-probability-floor"] ?
          "target fix too imprecise" : Object.keys(t.withheld || {})[0]) : "";
      return `${fmtContact(t.contactId)} · ${t.pulsesEmitted} pulses${reason ? ` · ${reason}` : ""} · ${fmtAge(t.evidenceAge)}` +
        (t.firedEvidenceAge > 30 ? ` · fired at age ${round(t.firedEvidenceAge)} s` : "");
    }));
    if (targets.some(t => t.pulsesEmitted > 0)) lines.push("Hits / enemy losses unconfirmed");
    if (targets.length > limit) lines.push(`+${targets.length - limit} targets · turn report`);
    for (const w of status.warnings || []) if (!(w.code === "OWN_SHIELD_FIRE_OBSTRUCTION" && status.blocker?.reason === "own-active-shield") &&
        !targets.slice(0, limit).some(t => t.contactId === w.contactId))
      lines.push(w.code === "OWN_SHIELD_FIRE_OBSTRUCTION" ?
        `Own shield · ${w.compatibility === "partial" ? `${round(w.compatibleFraction * 100)}% firing time clear` :
          "blocks laser"} — sync shield to laser` :
        `${fmtContact(w.contactId)} · stale fire: ${Number.isFinite(w.evidenceAge) ? `${round(w.evidenceAge)} s` : "age unknown"}`);
    return { text: lines.join("\n"), warning: !!status.blocker || targets.some(t => t.alerts?.length || t.allEvaluationsRejected) || !!status.warnings?.length,
      tip: (status.blocker?.recovery ? [`${summary}\n${status.blocker.recovery}`] : []).concat(targets.slice(0, Math.max(4, limit)).map(t => `${fmtContact(t.contactId)} · ${t.firePolicy} · ${t.pulsesEmitted} pulses\n` +
        `Withheld aim evaluations: ${Object.entries(t.withheld || {}).map(([k, n]) => `${k}: ${n}`).join(", ") || "none"}\n` +
        `Estimate radius (1σ): ${round(t.uncertaintyRadiusKm)} km · evaluated at ${round(t.relation?.at ?? t.at)} s` +
        (t.recovery ? `\n${t.recovery}` : "") +
        (t.recoveryForecast ? `\nForecast: ${t.recoveryForecast.action}` +
          (t.recoveryForecast.point ? ` (${round(t.recoveryForecast.point.x)}, ${round(t.recoveryForecast.point.y)}) km; arc ${round(t.recoveryForecast.phaseChangeRadians * 180 / Math.PI)}°` : "") : "") +
        (t.evidenceTrend ? `\nEvidence trend: ${t.evidenceTrend.status} since ${round(t.evidenceTrend.since)} s · own fire ${round(t.evidenceTrend.fireEpoch)} s. ${t.evidenceTrend.needed}` : "")
      )).concat((status.warnings || []).map(w => `${w.message} ${w.recovery || w.alternatives?.join("; ") || ""}`)).join("\n\n") };
  }
  // Rules v18 module signatures. Planning geometry uses only own planned state
  // and the public law (spectral-law.js, injected for Node tests). Receiver
  // constants share the ordinary game's rule source.
  const SIGNATURE_SENSOR = Parameters;
  const TASK_BANDS = Object.freeze(["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead"]);
  const spectralLaw = law => law || (typeof globalThis !== "undefined" ? globalThis.SpectralLaw : null);
  function plannedBandAmplitudes(inventory, { throttle = 0, activeSensor = false, laserEnabled = false, shieldRaised = false,
    deceiverTasked = false, jamming = false } = {}, law) {
    const L = spectralLaw(law), A = L.ACTIVITY, amplitudes = Object.fromEntries(L.BANDS.map(k => [k, 0]));
    let crossSection = 0, deceivers = 0;
    for (const m of inventory || []) {
      if (!(m.hp > 0) || !Object.hasOwn(amplitudes, m.type)) continue;
      let a = m.coldSignature ?? L.LAW.coldSignature;
      if (m.type === "drive") a += A.driveWarm * Math.max(0, throttle);
      if (m.type === "sensor" && activeSensor) a += A.activeSensor;
      if (m.type === "laser" && laserEnabled) a += A.laserEnabled;
      if (m.type === "shield" && shieldRaised) a += A.shieldRaised;
      if (m.type === "deceiver") { deceivers++; if (deceiverTasked || jamming) a += A.deceiverTasked; }
      amplitudes[m.type] += a; crossSection += L.moduleCrossSection(m.hp);
    }
    return { amplitudes, crossSection, deceivers };
  }
  // Rings around the protected hull for one deceiver task against a hypothetical
  // observer of arc `observerWidth` (rad), N = 1..3 same-arc sensor modules.
  // Fool: a concealed band reads present only inside r_f(N) = r_f(1)·√N.
  // Jam: J = min(jamAt(n, r, {jammerWidth, rxWidth, inWindow}), ceiling) — the
  // jammer's window gain ×G_rx for an observer facing it — divides passive and
  // active SNR alike (except the deceiver band) and widens bearing error by
  // √(1 + J); round-trip active echoes (1/r⁴) burn through only at shorter range.
  function deceptionRings({ amplitudes, crossSection = 0, deceiverCount = 1, deceiverWidth = Math.PI, effect, concealBands,
    projectBands, allocation, observerWidth = 2 * Math.PI, sensors = [1, 2, 3] }, law, sensor = SIGNATURE_SENSOR) {
    const L = spectralLaw(law), selected = L.LAW;
    const S = sensor.signalScale, G = L.gain(observerWidth), theta = selected.presenceThreshold;
    const root = r2 => r2 > 1 ? Math.sqrt(r2) : r2 > 0 ? 1 : 0;
    const out = { effect, observerWidth, gain: G, rings: [] };
    if (effect === "conceal") {
      let conceal, project, allocated;
      if (L.automatic({ allocation })) {
        const w = L.workspace(), loads = new Float64Array(L.BAND_COUNT);
        for (const [b, band] of L.BANDS.entries()) w.amplitude[b] = amplitudes[band] || 0;
        L.allocateInto(w.amplitude, w.manual, deceiverCount * L.gain(deceiverWidth), allocation, loads, w.order, w.roots, selected);
        conceal = L.BANDS.filter((_, b) => loads[b] > 0); project = [];
        out.expectedWide = L.BANDS.flatMap((band, b) => w.amplitude[b] > 0 ?
          [[band, w.amplitude[b] * L.transmission(loads[b], 2 * Math.PI, selected)]] : []);
        allocated = loads;
      } else ({ concealBands: conceal, projectBands: project } = L.taskBands({ concealBands, projectBands }, selected));
      const pairs = conceal.length + project.length;
      for (const band of conceal) for (const n of sensors) out.rings.push({ kind: "fool", band, sensors: n,
        radius: allocated ? L.classificationRange({ amplitude: (amplitudes[band] || 0) *
          L.transmission(allocated[L.bandOf(band)], observerWidth, selected), width: observerWidth, count: n, signalScale: S }, selected) :
          L.foolRange({ amplitude: amplitudes[band] || 0, width: observerWidth, deceiverCount, deceiverWidth, bands: pairs,
            sensors: n, signalScale: S }, selected),
        unconcealed: L.classificationRange({ amplitude: amplitudes[band] || 0, width: observerWidth, count: n, signalScale: S }, L.LAW) });
      for (const band of project) for (const n of sensors) out.rings.push({ kind: "project", band, sensors: n,
        radius: L.convincingRange({ band: L.bandOf(band), width: observerWidth, deceiverCount, deceiverWidth, bands: pairs,
          sensors: n, signalScale: S }, L.LAW) });
      // One monostatic active module of this arc (transmit and receive gain G)
      // detecting the spectrum-free round-trip echo (1/R⁴).
      out.rings.push({ kind: "reflection", sensors: 1, radius: L.activeRange({ crossSection, txWidth: observerWidth,
        signalScale: S, minSNR: sensor.minSNR }, L.LAW) });
    } else if (effect === "jam") {
      // Jam at 1 km; the receiver ceiling caps J, so each jammed ring is a
      // real burn-through radius (r²·(1 + J(r)) = k), never zero.
      const J0 = L.jamAt(deceiverCount, 1, { jamPower: sensor.jamPower, signalScale: S, jammerWidth: deceiverWidth,
        rxWidth: observerWidth, inWindow: true });
      const jamEmission = L.jamEmission(deceiverCount, deceiverWidth, sensor.jamPower), leak = jamEmission * L.ACTIVITY.jamLeakage;
      const band = TASK_BANDS.filter(k => k !== "deceiver").reduce((best, k) => (amplitudes[k] || 0) > (amplitudes[best] || 0) ? k : best, "drive");
      for (const n of sensors) {
        out.rings.push({ kind: "classify", band, sensors: n, jammed: false, radius: root((amplitudes[band] || 0) * S * G * n / theta) });
        out.rings.push({ kind: "classify", band, sensors: n, jammed: true,
          radius: L.jammedRadius((amplitudes[band] || 0) * S * G * n / theta, J0, selected) });
      }
      const sigmaLock = sensor.assumedTargetRadius / Math.sqrt(-2 * Math.log(1 - sensor.hitThreshold));
      const sigmaBearing = Math.max(.0005, sensor.bearingNoise / Math.sqrt(G));
      // A lock needs both a detected round-trip echo (n transmitting and
      // receiving modules, r⁴(1 + J) = k4) and bearing accuracy (r²(1 + J) = k).
      const lockSigma = crossSection > 0 ? crossSection : sensor.assumedTargetRadius ** 2;
      for (const n of sensors) {
        const clear = n * (sigmaLock / sigmaBearing) ** 2;
        const k4 = L.activeK4({ crossSection: lockSigma, txWidth: observerWidth, transmitters: n, count: n, signalScale: S,
          minSNR: sensor.minSNR }, L.LAW);
        out.rings.push({ kind: "lock", sensors: n, jammed: false, radius: Math.min(root(clear), L.jammedActiveRadius(k4, 0, L.LAW)) });
        out.rings.push({ kind: "lock", sensors: n, jammed: true,
          radius: Math.min(L.jammedRadius(clear, J0, selected), L.jammedActiveRadius(k4, J0, selected)) });
      }
      // The jammer's own deceiver band: jam energy is that band's signal and is
      // never masked by jam, so it classifies equally inside and outside the cone.
      // Leakage is unattributed splatter, not band evidence for other bands.
      const loud = (amplitudes.deceiver || 0) + jamEmission - leak * (L.BAND_COUNT - 2);
      for (const n of sensors)
        out.rings.push({ kind: "conspicuity", band: "deceiver", sensors: n, radius: root(loud * S * G * n / theta) });
      out.jamAmplitude = loud;
    }
    return out;
  }
  // Delivered fused band evidence → strip entries. Never states absence or
  // concealment: not-detected bands report only an upper bound on their share.
  function bandStrip(bands, now, law) {
    const L = spectralLaw(law);
    if (!bands || typeof bands !== "object" || !L) return null;
    const seen = [], quiet = [];
    let bound = null, latest = null;
    for (const kind of L.BANDS) {
      const v = bands[kind]; if (!v || typeof v !== "object") continue;
      if (Number.isFinite(v.epoch)) latest = Math.max(latest ?? -Infinity, v.epoch);
      if (v.state === "present" || v.state === "weak") {
        const evidence = L.bandEvidence(bands, kind, now, L.LAW);
        seen.push({ kind, state: v.state, confidence: evidence.confidence, snr: v.snr, age: Number.isFinite(now) && Number.isFinite(v.epoch) ? now - v.epoch : null });
      } else if (v.state === "not-detected") { quiet.push(kind); if (Number.isFinite(v.upperBound)) bound = Math.max(bound ?? 0, v.upperBound); }
    }
    return { seen, quiet, upperBound: bound, age: Number.isFinite(now) && latest !== null ? now - latest : null };
  }
  function bandTip(entry) {
    const name = glyphs[entry.kind]?.[0] || entry.kind;
    const status = entry.state === "weak" ? "weak (near threshold)" : "detected";
    return `${name} · ${status} · Confidence ${Math.round(entry.confidence * 100)}% · SNR ${Number(entry.snr).toFixed(1)} (θ 3)` +
      (entry.age !== null ? ` · ${Math.round(entry.age)} s old` : "");
  }
  function bandStripHTML(strip) {
    return strip?.seen.map(e => {
      const tip = escape(bandTip(e));
      return `<span class="band-chip ${e.state}" tabindex="0" role="img" data-band="${escape(e.kind)}" data-tip="${tip}"
      aria-label="${tip}">${icon(glyphs[e.kind] ? e.kind : "focus")}</span>`;
    }).join("") || "";
  }
  function drawFireControlRelation(ctx, transform, relation) {
    if (!relation) return;
    const from = transform.point(relation.from), limb = transform.point(relation.limb), estimate = transform.point(relation.estimate);
    ctx.save(); ctx.strokeStyle = "#ffbd38"; ctx.lineWidth = 1.5; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(limb.x, limb.y); ctx.stroke();
    ctx.setLineDash([]); ctx.beginPath();
    ctx.moveTo(limb.x - 4, limb.y - 4); ctx.lineTo(limb.x + 4, limb.y + 4);
    ctx.moveTo(limb.x + 4, limb.y - 4); ctx.lineTo(limb.x - 4, limb.y + 4); ctx.stroke();
    ctx.globalAlpha = .35; ctx.setLineDash([2, 5]);
    ctx.beginPath(); ctx.moveTo(limb.x, limb.y); ctx.lineTo(estimate.x, estimate.y); ctx.stroke(); ctx.restore();
  }
  return { frameRect, bodyColor, draftOrbit, mapLabelLeader, assemblyHistory, assemblyEditLabel, assemblyHistoryNotice, countIssueAction, countCommitFocus, kitCountRange, kitCountBound, kitPurchaseNote, describeKitCount,
    glyphs, icon, moduleStrip, moduleBubble, modulePaletteItem, moduleTransfer, moduleKinds, points, budgetReadout, kitDeltaTip, kitStats, kitReadout, kitStepper, kitCountEdit, showKitCountEdit, PURCHASE_LIMIT, purchaseLimitMessage, cancelledCountEdit, undoShortcut, ratedAcceleration, railReserve, escape, fleetEdit, fleetEditor, deploymentPlan, deployFeedback, arrivalCandidates, crossesSurface, moduleGesture, wheelFactor, zoomAt, instrumentButton, instrumentSelect, enhanceSelects, orbitArrowSize, orbitArrowCount, installHelp, mapInsets, hudObstacles, safeViewportRect, edgeThreats, pathState, contextMenu, placeOverlay, segmentIntersectsRect, compareMapLabels, mapLabelOccurrenceKey, placeMapLabel, timeScrubber, timeProjection, shipGlyph, surfaceLossMark, impactConsentControl, arrivalGeometry, canvasStyle, fontsReady, glowStroke, mapGlyphKind, mapGlyphRadius, relicMarkerKind, traceMapGlyph, mapGlyph, mapText, selectionBrackets, selectionHullRect, calloutTether, burnPie, dockCallout, controlAvailability, guardAvailability, orderAcknowledgements, idleContinuations, fireControlReadout, drawFireControlRelation, SIGNATURE_SENSOR, plannedBandAmplitudes, deceptionRings, bandStrip, bandStripHTML, strikeEditor, strikeGeometry };
});
