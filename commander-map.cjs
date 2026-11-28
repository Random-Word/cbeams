"use strict";
const crypto = require("node:crypto"), zlib = require("node:zlib");
const Play = require("./play-state.js"), Commands = require("./play-commands.js");
const UI = require("./tactical-ui.js");

const MAX_PNG_BYTES = 300 * 1024;
const MAX_FEATURES = 4096;
const finite = Number.isFinite;
const object = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const coordinate = { type: "number", minimum: -1e9, maximum: 1e9 };
const point = object({ x: coordinate, y: coordinate }, ["x", "y"]);
const radius = { type: "number", minimum: .001, maximum: 1e9 };
const inputSchema = object({
  lookup: object({ alias: { type: "string", minLength: 1, maxLength: 128 },
    snapshotId: { type: "string", minLength: 1, maxLength: 2048 } }, ["alias", "snapshotId"]),
  layer: { type: "integer", minimum: 0, maximum: 2 },
  focus: { oneOf: [
    object({ id: { type: "string", minLength: 1, maxLength: 128 }, radiusKm: radius }, ["id"]),
    object({ center: point, radiusKm: radius }, ["center", "radiusKm"]),
    object({ bbox: object({ minX: coordinate, minY: coordinate, maxX: coordinate, maxY: coordinate },
      ["minX", "minY", "maxX", "maxY"]) }, ["bbox"]),
  ] },
  overlays: object(Object.fromEntries(["standing", "draft", "coverage", "uncertainty", "gateways", "sites", "extraction"]
    .map(key => [key, { type: "boolean" }]))),
  coverageRadiusKm: radius,
  horizonSeconds: { type: "number", minimum: 1, maximum: 3600 },
  previewId: { type: "string", minLength: 1, maxLength: 128 },
  alternative: { type: "string", minLength: 1, maxLength: 128 },
  size: { type: "string", enum: ["standard", "large"] },
});
const defaults = { standing: true, draft: true, coverage: false, uncertainty: true, gateways: true, sites: true, extraction: true };
const glyphs = Object.freeze({ own: "filled-arrow", contact: "open-diamond",
  gateway: "paired-chevrons", site: "body-with-violet-diamond", bearing: "ray-wedge" });
const legend = [
  ["own", "OWN SHIP"], ["contact", "CONTACT"],
  ["gateway", "GATEWAY (NOT SHIP)"], ["site", "START SITE / FIX"], ["bearing", "BEARING: RANGE UNKNOWN"],
];
function invalid(field, message, recovery) {
  return Object.assign(new Error(message), { code: "INVALID_COMMAND", issues: [{
    code: "MAP_FIELD", path: field, message, recovery,
  }], recovery });
}
const position = v => [v?.x, v?.y].every(finite);
const ageText = v => finite(v) ? `${v < 60 ? Math.round(v * 100) / 100 : Math.round(v)}S` : "AGE?";
const kmText = v => Math.abs(v) >= 1e6 ? `${+(v / 1e6).toPrecision(3)}M` :
  Math.abs(v) >= 1e3 ? `${+(v / 1e3).toPrecision(3)}K` : `${+v.toPrecision(3)}`;

function contactFeature(view, contact, index) {
  // The same named, allowlisted projection as the text inspector. No world,
  // provenance identity or receiver history is consulted for physical poses.
  const row = Play.inspect({ ...view, contacts: [contact] }, { kind: "contact", id: contact.id }).data[0];
  const bearing = !!row.wedge;
  const base = { kind: bearing ? "bearing" : "contact", id: row.id, layer: row.layer,
    affiliation: "non-allied", glyph: bearing ? glyphs.bearing : glyphs.contact,
    alias: `${bearing ? "B" : "T"}${index + 1}`, receiverId: contact.ownerId ?? contact.receiverId ?? null,
    age: row.age ?? null, epoch: row.measurementEpoch ?? null,
    stateEpoch: row.stateEpoch ?? null,
    deliveredAt: row.deliveredAt ?? null };
  if (bearing) return { ...base, ...row.wedge.origin, direction: row.wedge.direction,
    angularSigma: row.wedge.uncertainty ?? null, range: null };
  let uncertainty = null;
  const cov = row.positionCovariance || row.covariance;
  if (Array.isArray(cov) && [cov[0]?.[0], cov[1]?.[1], cov[0]?.[1], cov[1]?.[0]].every(finite) &&
      cov[0][0] >= 0 && cov[1][1] >= 0) {
    const a = cov[0][0], b = (cov[0][1] + cov[1][0]) / 2, d = cov[1][1];
    const root = Math.hypot(a - d, 2 * b), low = (a + d - root) / 2;
    if (low >= -1e-9) uncertainty = { major: Math.sqrt(Math.max(0, (a + d + root) / 2)),
      minor: Math.sqrt(Math.max(0, low)), angle: .5 * Math.atan2(2 * b, a - d), model: "reported-1-sigma-covariance" };
  }
  if (!uncertainty && finite(row.positionSigma) && row.positionSigma >= 0) uncertainty = {
    major: row.positionSigma, minor: row.positionSigma, angle: 0, model: "reported-1-sigma-radius",
  };
  return { ...base, x: row.x, y: row.y, uncertainty,
    model: base.stateEpoch !== base.epoch ? "constant-velocity-estimate" : "reported-position-at-evidence-epoch" };
}
function siteRows(view) {
  const rows = new Map();
  for (const site of view.publicRelicSites) rows.set(site.bodyId, { id: site.bodyId, knowledge: "public-starting-site; current occupancy unknown" });
  const fixes = view.relic.anchored?.fixes || [view.relic.anchored?.fix || view.relic.fix].filter(Boolean);
  for (const fix of fixes) if (fix.kind === "body" && fix.bodyId && !rows.has(fix.bodyId))
    rows.set(fix.bodyId, { id: fix.bodyId, knowledge: "delivered-body-fix; current occupancy unknown" });
  return rows;
}
function bounds(features, focus, outerRadius, layer) {
  if (focus?.bbox) {
    const b = focus.bbox;
    if (b.maxX <= b.minX || b.maxY <= b.minY)
      throw invalid("focus.bbox", "Bounding box must have positive width and height.", "Increase maxX/maxY beyond minX/minY.");
    return { ...b };
  }
  if (focus?.center) return { minX: focus.center.x - focus.radiusKm, maxX: focus.center.x + focus.radiusKm,
    minY: focus.center.y - focus.radiusKm, maxY: focus.center.y + focus.radiusKm };
  if (focus?.id) {
    const f = features.find(f => f.id === focus.id && f.layer === layer);
    if (!f || !position(f)) throw invalid("focus.id", "Focus has no delivered position/origin on this layer.",
      "Use an exact own ship, public body/site, or delivered contact ID from inspect; select its layer. Bearing focus uses its historical receiver origin, never a guessed target.");
    const r = focus.radiusKm ?? Math.max(2000, f.radiusKm ? f.radiusKm * 5 : 0,
      f.uncertainty ? f.uncertainty.major * 5 : 0);
    return { minX: f.x - r, maxX: f.x + r, minY: f.y - r, maxY: f.y + r };
  }
  const visible = features.filter(f => f.layer === layer && position(f) && f.kind !== "bearing");
  if (!visible.length) return { minX: -outerRadius, maxX: outerRadius, minY: -outerRadius, maxY: outerRadius };
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const f of visible) {
    const extent = f.kind === "boundary" ? f.radiusKm : 0;
    minX = Math.min(minX, f.x - extent); maxX = Math.max(maxX, f.x + extent);
    minY = Math.min(minY, f.y - extent); maxY = Math.max(maxY, f.y + extent);
  }
  const pad = Math.max(2000, Math.max(maxX - minX, maxY - minY) * .12);
  return { minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad };
}
function target(view, ship, flight) {
  if (flight.point) return { ...flight.point, layer: flight.layer ?? ship.layer };
  if (flight.bodyId) return view.bodies.find(b => b.id === flight.bodyId) && {
    ...view.bodies.find(b => b.id === flight.bodyId), layer: 0 };
  if (flight.shipId) return view.own.find(s => s.id === flight.shipId);
  if (flight.nodeId) return (view.source.gateways || []).find(g => g.id === flight.nodeId && g.layer === ship.layer);
  if (flight.contactId || flight.cargoId) {
    const c = Play.resolveReceiverContact(view, flight.contactId || flight.cargoId, ship.id).contact;
    if (c?.kind !== "bearing") return c;
  }
}
function flightSketch(view, ship, flight, state, horizonSeconds) {
  let legs = flight?.mode === "sequence" ? flight.legs.slice(state === "draft" ? 0 : ship.flightProgress?.index || 0) :
    [flight || { mode: "coast" }];
  if (state !== "draft") {
    const mission = Play.mission(view, ship, false);
    if (mission.activeFlight.mode === "coast" || mission.flightStatus === "complete-coasting") legs = [{ mode: "coast" }];
  }
  const points = [{ x: ship.x, y: ship.y, layer: ship.layer }], intent = [];
  let elapsed = 0, x = ship.x, y = ship.y, vx = ship.vx, vy = ship.vy;
  if (![x, y, vx, vy].every(finite)) return null;
  for (let i = 0; i < legs.length && elapsed < horizonSeconds; i++) {
    const f = legs[i];
    if (!["coast", "burn"].includes(f.mode)) {
      const t = target(view, ship, f);
      if (position(t) && (t.layer ?? 0) === ship.layer) intent.push({ x: t.x, y: t.y, mode: f.mode });
      break;
    }
    let duration = finite(f.duration) ? f.duration : horizonSeconds;
    if (finite(f.duration) && state !== "draft" && i === 0 && finite(f.startedAt ?? ship.flightProgress?.startedAt))
      duration = Math.max(0, duration - (view.time - (f.startedAt ?? ship.flightProgress.startedAt)));
    const span = Math.min(horizonSeconds - elapsed, duration), acceleration = finite(ship.acceleration) ?
      ship.acceleration * (f.power ?? 1) * (f.emergencyPower ? 1.5 : 1) : null;
    if (f.mode === "burn" && (!finite(f.heading) || !finite(acceleration))) break;
    const ax = f.mode === "burn" ? acceleration * Math.cos(f.heading) : 0;
    const ay = f.mode === "burn" ? acceleration * Math.sin(f.heading) : 0;
    for (let step = 1; step <= 24 && span > 0; step++) {
      const dt = span * step / 24;
      points.push({ x: x + vx * dt + .5 * ax * dt * dt, y: y + vy * dt + .5 * ay * dt * dt, layer: ship.layer });
    }
    x += vx * span + .5 * ax * span * span; y += vy * span + .5 * ay * span * span;
    vx += ax * span; vy += ay * span; elapsed += span;
  }
  return { kind: "path", id: ship.id, layer: ship.layer, state, points, intent,
    model: "kinematic-order-sketch; no-gravity/no-guidance; stops-at-goal-gate" };
}
function coverageFeatures(ship, radiusKm) {
  const groups = ship.effectiveSensors || (ship.inventory || []).filter(m => m.type === "sensor" && m.hp > 0).map(m =>
    ({ id: m.id, count: 1, ...(m.mission || ship.systems?.sensor || {}) }));
  return groups.filter(g => (g.count ?? g.moduleIds?.length ?? 0) > 0 && g.mode !== "off" &&
    (!g.schedule || g.schedule.duty > 0) && finite(g.width) && (finite(g.heading) || g.width >= Math.PI * 2)).map(g => ({
    kind: "coverage", id: ship.id, groupId: g.id, x: ship.x, y: ship.y, layer: ship.layer,
    heading: finite(g.heading) ? g.heading : 0, width: g.width, active: g.active === true, radiusKm,
    model: "nominal-current-heading/FOV; radius-is-not-sensor-range; ignores-duty-timing/steering/occlusion/SNR/light-time",
  }));
}
function viewportBounds(b, width, height) {
  const x = (b.minX + b.maxX) / 2, y = (b.minY + b.maxY) / 2;
  const ratio = (width - 72) / (height - 350);
  const halfX = Math.max((b.maxX - b.minX) / 2, (b.maxY - b.minY) * ratio / 2);
  const halfY = halfX / ratio;
  return { minX: x - halfX, maxX: x + halfX, minY: y - halfY, maxY: y + halfY };
}
function crosses(a, z, b) {
  if (!position(a) || !position(z)) return false;
  let lo = 0, hi = 1;
  for (const axis of ["X", "Y"]) {
    const key = axis.toLowerCase(), d = z[key] - a[key];
    if (!d) { if (a[key] < b[`min${axis}`] || a[key] > b[`max${axis}`]) return false; continue; }
    const t = [(b[`min${axis}`] - a[key]) / d, (b[`max${axis}`] - a[key]) / d].sort((a, b) => a - b);
    lo = Math.max(lo, t[0]); hi = Math.min(hi, t[1]);
    if (lo > hi) return false;
  }
  return true;
}
function intersects(f, b, margin) {
  const box = { minX: b.minX - margin, maxX: b.maxX + margin, minY: b.minY - margin, maxY: b.maxY + margin };
  if (f.kind === "boundary") return true;
  if (f.kind === "path") return f.points.some(p => crosses(p, p, box)) ||
    f.points.some((p, i) => i && crosses(f.points[i - 1], p, box)) ||
    f.intent.some(t => crosses(f.points.at(-1), t, box));
  if (!position(f)) return false;
  if (f.kind === "bearing") {
    if (!finite(f.direction)) return false;
    const length = Math.hypot(f.x - (b.minX + b.maxX) / 2, f.y - (b.minY + b.maxY) / 2) +
      Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
    return [f.direction, f.direction - (f.angularSigma || 0), f.direction + (f.angularSigma || 0)]
      .some(a => crosses(f, { x: f.x + length * Math.cos(a), y: f.y + length * Math.sin(a) }, box)) ||
      [box.minX, box.maxX].some(x => [box.minY, box.maxY].some(y =>
        Math.abs(Math.atan2(Math.sin(Math.atan2(y - f.y, x - f.x) - f.direction),
          Math.cos(Math.atan2(y - f.y, x - f.x) - f.direction))) <= (f.angularSigma || 0)));
  }
  const extent = f.uncertainty?.major ?? f.radiusKm ?? 0;
  return f.x + extent >= box.minX && f.x - extent <= box.maxX &&
    f.y + extent >= box.minY && f.y - extent <= box.maxY;
}
function simplifyPath(f, tolerance) {
  if (f.points.length <= 256) return f;
  const points = f.points, anchors = [0];
  for (let i = 1; i < points.length - 1; i++)
    if (points[i].legIndex !== points[i - 1].legIndex) anchors.push(i - 1, i);
  anchors.push(points.length - 1);
  const fixed = [...new Set(anchors)].sort((a, b) => a - b);
  let indices;
  do {
    const kept = new Set(fixed), stack = fixed.slice(1).map((end, i) => [fixed[i], end]);
    while (stack.length) {
      const [start, end] = stack.pop(), a = points[start], z = points[end], dx = z.x - a.x, dy = z.y - a.y;
      let far = -1, distance = tolerance * tolerance;
      for (let i = start + 1; i < end; i++) {
        const p = points[i], t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
        const d = (p.x - a.x - t * dx) ** 2 + (p.y - a.y - t * dy) ** 2;
        if (d > distance) { distance = d; far = i; }
      }
      if (far >= 0) { kept.add(far); stack.push([start, far], [far, end]); }
    }
    indices = [...kept].sort((a, b) => a - b);
    if (indices.length <= Math.max(256, fixed.length)) break;
    tolerance *= 2;
  } while (finite(tolerance));
  return { ...f, points: indices.map(i => points[i]), simplifiedPoints: points.length - indices.length,
    maximumDeviationKm: tolerance };
}
function aggregateEvidence(rows, budget, b, focusId) {
  if (rows.length <= budget) return rows;
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  rows.sort((a, z) => Number(z.id === focusId) - Number(a.id === focusId) ||
    (a.kind === "bearing" ? (a.age ?? Infinity) - (z.age ?? Infinity) : 0) ||
    Math.hypot(a.x - cx, a.y - cy) - Math.hypot(z.x - cx, z.y - cy) || (a.age ?? Infinity) - (z.age ?? Infinity));
  const detailed = rows.slice(0, Math.min(128, Math.floor(budget / 4)));
  const rest = rows.slice(detailed.length), room = Math.max(1, budget - detailed.length);
  const extent = rest.reduce((r, f) => Math.max(r, Math.abs(f.x - cx), Math.abs(f.y - cy)), 0);
  let cell = (b.maxX - b.minX) / 24, angularCell = Math.PI / 32, groups;
  do {
    groups = new Map();
    for (const f of rest) {
      const angle = ((f.direction || 0) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
      const key = [f.kind, f.affiliation, Math.floor((f.x - cx) / cell), Math.floor((f.y - cy) / cell),
        f.kind === "bearing" ? Math.floor(angle / angularCell) : ""].join(":");
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(f);
    }
    if (groups.size <= room || cell > extent * 4 &&
      angularCell >= Math.PI * 2) break;
    cell *= 2; angularCell = Math.min(Math.PI * 2, angularCell * 2);
  } while (finite(cell));
  return detailed.concat([...groups.values()].slice(0, room).map(members => {
    const f = members.reduce((a, z) => (z.age ?? Infinity) < (a.age ?? Infinity) ? z : a);
    if (members.length === 1) return f;
    const envelope = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    for (const m of members) {
      const r = m.uncertainty?.major || 0;
      envelope.minX = Math.min(envelope.minX, m.x - r); envelope.maxX = Math.max(envelope.maxX, m.x + r);
      envelope.minY = Math.min(envelope.minY, m.y - r); envelope.maxY = Math.max(envelope.maxY, m.y + r);
    }
    return { ...f, estimateCount: members.length, memberIds: [f, ...members.filter(m => m !== f)].slice(0, 12).map(m => m.id),
      omittedMemberKeys: Math.max(0, members.length - 12),
      oldestAge: members.every(m => finite(m.age)) ? members.reduce((age, m) => Math.max(age, m.age), 0) : null,
      ...(f.kind === "contact" ? { uncertainty: null, envelope,
        aggregation: "display-estimate-envelope; not-covariance-or-hull-count" } :
        { omittedRayShapes: members.length - 1, aggregation: "representative-delivered-bearing; remaining-rays-omitted" }) };
  }));
}
function budgetScene(scene) {
  const b = scene.viewportKm, pixelKm = (b.maxX - b.minX) / (scene.size[0] - 72);
  const sourceCounts = {}, culledCounts = {};
  for (const f of scene.features) sourceCounts[f.kind] = (sourceCounts[f.kind] || 0) + 1;
  const visible = scene.features.filter(f => {
    if (f.id === scene.focusId || intersects(f, b, pixelKm * 32)) return true;
    culledCounts[f.kind] = (culledCounts[f.kind] || 0) + 1; return false;
  }).map(f => f.kind === "path" ? simplifyPath(f, pixelKm) : f);
  let essential = visible.filter(f => !["contact", "bearing"].includes(f.kind)), compactedPathSegments = 0;
  if (essential.length > MAX_FEATURES - 1024) {
    const paths = new Map(), kept = [];
    for (const f of essential) {
      if (f.kind !== "path" || f.intent.length) { kept.push(f); continue; }
      const key = [f.id, f.state, f.model].join(":");
      if (!paths.has(key)) { const path = { ...f }; paths.set(key, path); kept.push(path); continue; }
      const path = paths.get(key);
      (path.segments ||= [path.points]).push(f.points);
      path.simplifiedPoints = (path.simplifiedPoints || 0) + (f.simplifiedPoints || 0);
      compactedPathSegments++;
    }
    essential = kept;
  }
  const evidence = visible.filter(f => ["contact", "bearing"].includes(f.kind));
  const room = Math.max(2, MAX_FEATURES - essential.length);
  const reduced = ["contact", "bearing"].flatMap(kind => aggregateEvidence(evidence.filter(f => f.kind === kind),
    Math.max(1, Math.min(kind === "contact" ? 128 : 64, Math.floor(room / 2))), b, scene.focusId));
  scene.features = essential.concat(reduced);
  scene.detail = { sourceCounts, culledCounts, representedEstimates: reduced.reduce((n, f) => n + (f.estimateCount || 1), 0),
    omittedEstimates: evidence.length - reduced.reduce((n, f) => n + (f.estimateCount || 1), 0),
    clusteredEstimates: reduced.reduce((n, f) => n + (f.estimateCount || 0), 0),
    clusters: reduced.filter(f => f.estimateCount).length,
    omittedRayShapes: reduced.reduce((n, f) => n + (f.omittedRayShapes || 0), 0),
    compactedPathSegments,
    simplifiedPathPoints: essential.reduce((n, f) => n + (f.simplifiedPoints || 0), 0) };
  const culled = Object.values(culledCounts).reduce((a, z) => a + z, 0), d = scene.detail;
  if (culled || d.clusters) scene.notes.unshift(`${culled} OFFSCREEN; ${d.clusteredEstimates} EST IN ${d.clusters} CLUSTERS / NOT HULL COUNTS`);
  if (d.omittedEstimates) scene.notes.unshift(`${d.omittedEstimates} ESTIMATES OMITTED; INSPECT FULL EVIDENCE`);
  if (d.omittedRayShapes) scene.notes.unshift(`${d.omittedRayShapes} BEARING RAYS OMITTED; INSPECT FULL EVIDENCE`);
  if (d.simplifiedPathPoints) scene.notes.unshift(`${d.simplifiedPathPoints} PATH POINTS SIMPLIFIED; EXACT PREVIEW RETAINED`);
  if (d.compactedPathSegments) scene.notes.unshift(`${d.compactedPathSegments} PATH SEGMENTS PACKED; DISCONTINUITIES RETAINED`);
}
function buildScene(view, args = {}, { draft, preview, sealedCommand } = {}) {
  Commands.validate(args, inputSchema);
  if (view.scope !== "commander") throw invalid("scope", "Map is commander-only in this implementation.",
    "Captains should use their receiver-local situation/inspect tools.");
  const layer = args.layer ?? 0, overlays = { ...defaults, ...args.overlays }, features = [], sites = siteRows(view);
  for (const b of layer === 0 ? view.bodies : []) if (position(b)) features.push({
    kind: "body", id: b.id, name: b.name || b.id, x: b.x, y: b.y, radiusKm: b.radius, layer: 0,
    glyph: UI.mapGlyphKind(b), ...(overlays.sites && sites.has(b.id) ? { site: sites.get(b.id) } : {}),
  });
  if (overlays.gateways) for (const g of view.source.gateways || []) if (g.layer === layer && position(g))
    features.push({ kind: "gateway", id: g.id, x: g.x, y: g.y, layer, toLayer: g.toLayer, glyph: UI.mapGlyphKind(g) });
  const outerRadius = view.rules.outerRadius || 4000000;
  const layerRow = view.source.layers?.[layer];
  const layerScale = typeof layerRow === "number" ? layerRow :
    layerRow?.scale ?? view.rules.layerScales?.[layer] ?? [1, .25, .0625][layer];
  const boundaryRadiusKm = outerRadius * layerScale;
  features.push({ kind: "boundary", id: "system-boundary", layer, x: 0, y: 0,
    radiusKm: boundaryRadiusKm, extraction: overlays.extraction && layer === 0 });
  const own = view.own.filter(s => s.alive !== false && s.layer === layer && position(s));
  const validDraft = draft && draft.snapshotId === Play.snapshot(view) && !view.source.submitted && !view.source.resolving;
  const sealed = view.source.submitted && sealedCommand?.turn === view.source.turn;
  for (const s of own) {
    features.push({ kind: "own", id: s.id, name: s.name || s.id, x: s.x, y: s.y, vx: s.vx, vy: s.vy,
      layer, glyph: glyphs.own, state: view.source.submitted ? "sealed" : "standing",
      outsideBoundary: Math.hypot(s.x, s.y) > boundaryRadiusKm,
      radialVelocity: [s.vx, s.vy].every(finite) ?
        (Math.hypot(s.x, s.y) > 0 ? (s.x * s.vx + s.y * s.vy) / Math.hypot(s.x, s.y) : 0) : null });
    if (overlays.standing) {
      const acceptedFlight = sealed && sealedCommand.command.groups?.find(g => g.shipIds.includes(s.id))?.flight;
      const sketch = flightSketch(view, s, acceptedFlight || s.flight, acceptedFlight ? "draft" : "standing", args.horizonSeconds ?? 600);
      if (sketch && sealed) sketch.state = "sealed";
      if (sketch) features.push(sketch);
    }
    const patch = validDraft && draft.input.command?.groups?.find(g => g.shipIds.includes(s.id));
    if (overlays.draft && patch?.flight && !preview) {
      const sketch = flightSketch(view, s, patch.flight, "draft", args.horizonSeconds ?? 600);
      if (sketch) features.push(sketch);
    }
    if (overlays.coverage) features.push(...coverageFeatures(s, args.coverageRadiusKm ?? Play.nominalCoverage.radiusKm));
  }
  if (preview && overlays.draft) {
    if (!validDraft || preview.snapshotId !== Play.snapshot(view) || preview.draftId !== draft.id)
      throw invalid("previewId", "The stored preview is not bound to this current draft.", "Run preview_draft for this exact draftId/snapshotId and use its new previewId.");
    let forecast = preview.result;
    if (forecast.alternatives) {
      const alternative = forecast.alternatives.find(a => a.name === args.alternative);
      if (!alternative || alternative.error) throw invalid("alternative", "Select a successful stored preview alternative by name.",
        "Use a successful name returned by preview_draft; failed alternatives have no trajectory.");
      forecast = alternative.forecast;
    } else if (args.alternative) throw invalid("alternative", "This preview has no named alternatives.", "Omit alternative.");
    for (const path of forecast.paths || []) {
      const id = path.id || path.shipId;
      if (!own.some(s => s.id === id)) continue;
      const points = path.points || [], segments = [];
      let segment;
      for (const p of points) {
        if (!position(p) || p.layer !== layer) { segment = null; continue; }
        if (!segment || segment.segment !== p.segment) { segment = { segment: p.segment, points: [] }; segments.push(segment); }
        segment.points.push({ x: p.x, y: p.y, layer, ...(finite(p.legIndex) ? { legIndex: p.legIndex } : {}) });
      }
      for (const segment of segments) features.push({ kind: "path", id, layer, state: "draft",
        points: segment.points, intent: [], model: "stored-numerical-own-forecast" });
    }
  }
  view.contacts.forEach((c, i) => { if (c.layer === layer) features.push(contactFeature(view, c, i)); });
  const notes = ["CONTACTS: REPORTED/CV; AGE=OBSERVATION; +N=ESTIMATES", view.rules.signalPropagation === "instant-v1" ?
    "INSTANT-SIGNAL EXPERIMENT / RAYS: RANGE UNKNOWN" : "RAYS: RANGE UNKNOWN; DELIVERED LIGHT IS DELAYED"];
  if (view.source.submitted && !sealed) notes.push("TURN LOCKED; SEALED PATH UNAVAILABLE; STANDING SHOWN");
  if (overlays.coverage) notes.push(`COVERAGE: ${args.coverageRadiusKm ?? Play.nominalCoverage.radiusKm} KM NOMINAL FOV; NOT DETECTION RANGE`);
  if (overlays.standing || overlays.draft) notes.unshift(preview ? "DRAFT: STORED FORECAST; STANDING: KINEMATIC SKETCH" :
    `PATHS: ${args.horizonSeconds ?? 600}S KINEMATIC; NO GRAVITY / GUIDANCE`);
  if (overlays.standing || overlays.draft) notes.push("GOAL LINKS ARE INTENT, NOT PREDICTED TRAJECTORIES");
  if (draft && !validDraft) notes.push("STALE / SEALED DRAFT NOT SHOWN");
  if (!own.length) notes.push(view.source.phase === "deployment" ? "DEPLOYMENT: NO OWN HULLS YET" : "NO LIVE OWN SHIPS ON THIS LAYER");
  const scene = { version: "commander-map-v1", snapshotId: Play.snapshot(view), epoch: view.time ?? null, layer,
    layerName: ["NORMAL SPACE", "FOLDED 1", "FOLDED 2"][layer], size: args.size === "large" ? [1600, 1200] : [1280, 960],
    features, legend, overlays, notes, focusId: args.focus?.id ?? null,
    bounds: bounds(features, args.focus, boundaryRadiusKm, layer),
    boundary: { radiusKm: boundaryRadiusKm, ownOutsideCount: features.filter(f => f.kind === "own" && f.outsideBoundary).length } };
  scene.viewportKm = viewportBounds(scene.bounds, ...scene.size);
  budgetScene(scene);
  return scene;
}

// Small original bitmap alphabet: 5x7 cells, rendered at three pixels per cell.
// Crisp indexed colour avoids font/runtime dependencies and keeps PNGs bounded.
const alphabet = {
  A:"01110/10001/10001/11111/10001/10001/10001",B:"11110/10001/10001/11110/10001/10001/11110",
  C:"01111/10000/10000/10000/10000/10000/01111",D:"11110/10001/10001/10001/10001/10001/11110",
  E:"11111/10000/10000/11110/10000/10000/11111",F:"11111/10000/10000/11110/10000/10000/10000",
  G:"01111/10000/10000/10111/10001/10001/01111",H:"10001/10001/10001/11111/10001/10001/10001",
  I:"11111/00100/00100/00100/00100/00100/11111",J:"00111/00010/00010/00010/10010/10010/01100",
  K:"10001/10010/10100/11000/10100/10010/10001",L:"10000/10000/10000/10000/10000/10000/11111",
  M:"10001/11011/10101/10101/10001/10001/10001",N:"10001/11001/10101/10011/10001/10001/10001",
  O:"01110/10001/10001/10001/10001/10001/10001/01110",P:"11110/10001/10001/11110/10000/10000/10000",
  Q:"01110/10001/10001/10001/10101/10010/01101",R:"11110/10001/10001/11110/10100/10010/10001",
  S:"01111/10000/10000/01110/00001/00001/11110",T:"11111/00100/00100/00100/00100/00100/00100",
  U:"10001/10001/10001/10001/10001/10001/01110",V:"10001/10001/10001/10001/10001/01010/00100",
  W:"10001/10001/10001/10101/10101/10101/01010",X:"10001/10001/01010/00100/01010/10001/10001",
  Y:"10001/10001/01010/00100/00100/00100/00100",Z:"11111/00001/00010/00100/01000/10000/11111",
  0:"01110/10011/10101/10101/11001/10001/01110",1:"00100/01100/00100/00100/00100/00100/01110",
  2:"01110/10001/00001/00010/00100/01000/11111",3:"11110/00001/00001/01110/00001/00001/11110",
  4:"00010/00110/01010/10010/11111/00010/00010",5:"11111/10000/10000/11110/00001/00001/11110",
  6:"01110/10000/10000/11110/10001/10001/01110",7:"11111/00001/00010/00100/01000/01000/01000",
  8:"01110/10001/10001/01110/10001/10001/01110",9:"01110/10001/10001/01111/00001/00001/01110",
  "-":"00000/00000/00000/11111/00000/00000/00000", ".":"00000/00000/00000/00000/00000/00110/00110",
  ":":"00000/00110/00110/00000/00110/00110/00000", "/":"00001/00001/00010/00100/01000/10000/10000",
  ";":"00000/00110/00110/00000/00110/00100/01000",
  "+":"00000/00100/00100/11111/00100/00100/00000", "?":"01110/10001/00001/00010/00100/00000/00100",
  "(":"00010/00100/01000/01000/01000/00100/00010", ")":"01000/00100/00010/00010/00010/00100/01000",
  ",":"00000/00000/00000/00000/00110/00100/01000", "=":"00000/00000/11111/00000/11111/00000/00000",
  a:"00000/00000/01110/00001/01111/10001/01111",b:"10000/10000/10110/11001/10001/10001/11110",
  c:"00000/00000/01111/10000/10000/10000/01111",d:"00001/00001/01101/10011/10001/10001/01111",
  e:"00000/00000/01110/10001/11111/10000/01111",f:"00110/01001/01000/11100/01000/01000/01000",
  g:"00000/00000/01111/10001/01111/00001/01110",h:"10000/10000/10110/11001/10001/10001/10001",
  i:"00100/00000/01100/00100/00100/00100/01110",j:"00010/00000/00110/00010/00010/10010/01100",
  k:"10000/10000/10010/10100/11000/10100/10010",l:"01100/00100/00100/00100/00100/00100/01110",
  m:"00000/00000/11010/10101/10101/10101/10101",n:"00000/00000/10110/11001/10001/10001/10001",
  o:"00000/00000/01110/10001/10001/10001/01110",p:"00000/01110/10001/10001/11110/10000/10000",
  q:"00000/01110/10001/10001/01111/00001/00001",r:"00000/00000/10110/11001/10000/10000/10000",
  s:"00000/00000/01111/10000/01110/00001/11110",t:"01000/01000/11100/01000/01000/01001/00110",
  u:"00000/00000/10001/10001/10001/10011/01101",v:"00000/00000/10001/10001/10001/01010/00100",
  w:"00000/00000/10001/10001/10101/10101/01010",x:"00000/00000/10001/01010/00100/01010/10001",
  y:"00000/00000/10001/10001/01111/00001/01110",z:"00000/00000/11111/00010/00100/01000/11111",
};
const palette = ["#02090f", "#d4f9ff", "#00e5ff", "#348aff", "#ff367d", "#ffbd38",
  "#b482ff", "#53ffa8", "#8cc6d7", "#17576b", "#153038", "#baabed", "#125187", "#582345", "#304960"];
const C = { bg: 0, ink: 1, cyan: 2, own: 3, enemy: 4, amber: 5, violet: 6, green: 7, muted: 8, grid: 9, coverage: 10, site: 11, path: 12, uncertainty: 13 };
class Raster {
  constructor(width, height) { this.width = width; this.height = height; this.pixels = Buffer.alloc(width * height); this.clip = [0, 0, width - 1, height - 1]; }
  pixel(x, y, color) {
    x = Math.round(x); y = Math.round(y);
    if (x >= this.clip[0] && x <= this.clip[2] && y >= this.clip[1] && y <= this.clip[3])
      this.pixels[y * this.width + x] = color;
  }
  rect(x, y, w, h, color) { for (let yy = Math.round(y); yy < y + h; yy++) for (let xx = Math.round(x); xx < x + w; xx++) this.pixel(xx, yy, color); }
  line(a, b, color, width = 2, dash = 0) {
    if (![a.x, a.y, b.x, b.y].every(finite)) return;
    // Liang-Barsky clipping bounds work even for enormous off-map ellipses.
    const dx = b.x - a.x, dy = b.y - a.y;
    let lo = 0, hi = 1;
    for (const [p, q] of [[-dx, a.x - this.clip[0]], [dx, this.clip[2] - a.x],
      [-dy, a.y - this.clip[1]], [dy, this.clip[3] - a.y]]) {
      if (p === 0) { if (q < 0) return; }
      else { const r = q / p; if (p < 0) lo = Math.max(lo, r); else hi = Math.min(hi, r); }
      if (lo > hi) return;
    }
    const x = a.x + lo * dx, y = a.y + lo * dy, spanX = (hi - lo) * dx, spanY = (hi - lo) * dy;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(spanX), Math.abs(spanY))));
    for (let i = 0; i <= steps; i++) if (!dash || Math.floor(i / dash) % 2 === 0)
      this.rect(x + spanX * i / steps - width / 2, y + spanY * i / steps - width / 2, width, width, color);
    return { x: x + spanX / 2, y: y + spanY / 2 };
  }
  poly(points, color, width = 2, dash = 0, closed = false) {
    for (let i = 1; i < points.length; i++) this.line(points[i - 1], points[i], color, width, dash);
    if (closed && points.length) this.line(points.at(-1), points[0], color, width, dash);
  }
  ellipse(q, rx, ry, angle, color, dash = 0, start = 0, end = Math.PI * 2) {
    const points = [];
    for (let i = 0; i <= 192; i++) {
      const t = start + (end - start) * i / 192, x = rx * Math.cos(t), y = ry * Math.sin(t);
      points.push({ x: q.x + x * Math.cos(angle) - y * Math.sin(angle), y: q.y + x * Math.sin(angle) + y * Math.cos(angle) });
    }
    this.poly(points, color, 1, dash);
  }
  circle(q, radius, color, dash = 0) {
    const full = Math.PI * 2, angles = [0, Math.PI / 2, Math.PI, Math.PI * 1.5, full];
    const add = a => angles.push((a + full) % full);
    for (const x of [this.clip[0], this.clip[2]]) {
      const v = (x - q.x) / radius;
      if (Math.abs(v) <= 1) { const a = Math.acos(v); add(a); add(-a); }
    }
    for (const y of [this.clip[1], this.clip[3]]) {
      const v = (y - q.y) / radius;
      if (Math.abs(v) <= 1) { const a = Math.asin(v); add(a); add(Math.PI - a); }
    }
    angles.sort((a, b) => a - b);
    const point = a => ({ x: q.x + radius * Math.cos(a), y: q.y + radius * Math.sin(a) });
    const inside = p => p.x >= this.clip[0] && p.x <= this.clip[2] && p.y >= this.clip[1] && p.y <= this.clip[3];
    let anchor = null;
    // Tessellate only visible arcs, with subpixel chord error even at tight focus.
    const step = Math.max(1e-9, 2 * Math.acos(Math.max(-1, 1 - .25 / radius)));
    for (let i = 1; i < angles.length; i++) {
      const start = angles[i - 1], end = angles[i], middle = point((start + end) / 2);
      if (end === start || !inside(middle)) continue;
      const count = Math.max(1, Math.ceil((end - start) / step)), points = [];
      for (let j = 0; j <= count; j++) points.push(point(start + (end - start) * j / count));
      this.poly(points, color, 1, dash);
      for (const p of [middle, ...points]) if (inside(p) && (!anchor || p.y < anchor.y)) anchor = p;
    }
    return anchor;
  }
  text(text, x, y, color = C.ink, scale = 3, preserveCase = false) {
    const printable = (preserveCase ? String(text) : String(text).toUpperCase()).slice(0, 120);
    for (const char of printable) {
      const rows = (alphabet[char] || (char === " " ? "" : alphabet["?"])).split("/");
      rows.forEach((row, yy) => [...row].forEach((cell, xx) => { if (cell === "1") this.rect(x + xx * scale, y + yy * scale, scale, scale, color); }));
      x += 6 * scale;
    }
  }
  sharedGlyph(kind, q, radius, color) {
    let path = [], first;
    const flush = () => { this.poly(path, color, 2); path = []; };
    const ctx = {
      beginPath: flush, moveTo: (x, y) => { flush(); path.push({ x, y }); first = { x, y }; },
      lineTo: (x, y) => { path.push({ x, y }); },
      closePath: () => { if (first) path.push(first); },
      arc: (x, y, r, a, b) => { flush(); this.ellipse({ x, y }, r, r, 0, color, 0, a, b); },
    };
    UI.traceMapGlyph(ctx, kind, q, radius); flush();
  }
  glyph(kind, q, color, heading = -Math.PI / 2) {
    if (kind === "own") {
      const points = UI.shipGlyph(q, heading).map(p => ({ x: q.x + (p.x - q.x) * 1.7, y: q.y + (p.y - q.y) * 1.7 }));
      for (let y = Math.floor(Math.min(...points.map(p => p.y))); y <= Math.ceil(Math.max(...points.map(p => p.y))); y++) {
        const intersections = [];
        for (let i = 0; i < points.length; i++) {
          const a = points[i], b = points[(i + 1) % points.length];
          if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y))
            intersections.push(a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y));
        }
        intersections.sort((a, b) => a - b);
        for (let i = 0; i + 1 < intersections.length; i += 2)
          this.line({ x: intersections[i], y }, { x: intersections[i + 1], y }, color, 1);
      }
      this.poly(points, color, 2, 0, true);
    } else if (kind === "contact" || kind === "non-allied") this.sharedGlyph("relic-fix", q, 10, color);
    else if (kind === "unknown") { this.line({ x: q.x - 7, y: q.y - 7 }, { x: q.x + 7, y: q.y + 7 }, color);
      this.line({ x: q.x - 7, y: q.y + 7 }, { x: q.x + 7, y: q.y - 7 }, color); }
    else if (kind === "gateway") this.sharedGlyph("gateway-down", q, 10, C.amber);
    else if (kind === "site") { this.sharedGlyph("planet", q, 7, C.amber); this.sharedGlyph("relic-fix", q, 14, C.site); }
    else if (kind === "bearing") { this.line({ x: q.x - 10, y: q.y + 5 }, { x: q.x + 10, y: q.y - 7 }, C.violet);
      this.line({ x: q.x - 10, y: q.y + 5 }, { x: q.x + 10, y: q.y - 2 }, C.violet); }
  }
  png() {
    const raw = Buffer.alloc((this.width + 1) * this.height);
    for (let y = 0; y < this.height; y++) this.pixels.copy(raw, y * (this.width + 1) + 1, y * this.width, (y + 1) * this.width);
    const header = Buffer.alloc(13); header.writeUInt32BE(this.width); header.writeUInt32BE(this.height, 4); header[8] = 8; header[9] = 3;
    const colors = Buffer.from(palette.flatMap(hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16))));
    return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("PLTE", colors),
      chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
  }
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function chunk(type, bytes) {
  const tag = Buffer.from(type), size = Buffer.alloc(4), crc = Buffer.alloc(4); size.writeUInt32BE(bytes.length);
  let value = 0xffffffff;
  for (const byte of Buffer.concat([tag, bytes])) value = crcTable[(value ^ byte) & 255] ^ (value >>> 8);
  crc.writeUInt32BE((value ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, tag, bytes, crc]);
}
function render(scene) {
  const [width, height] = scene.size, image = new Raster(width, height), footer = height - 235;
  const area = { left: 36, right: width - 36, top: 75, bottom: footer - 40 };
  const b = scene.viewportKm, scale = Math.min((area.right - area.left) / (b.maxX - b.minX), (area.bottom - area.top) / (b.maxY - b.minY));
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2, midX = (area.left + area.right) / 2, midY = (area.top + area.bottom) / 2;
  const project = p => ({ x: midX + (p.x - cx) * scale, y: midY - (p.y - cy) * scale });
  const onMap = q => q.x >= area.left && q.x <= area.right && q.y >= area.top && q.y <= area.bottom;
  const ownFeatures = scene.features.filter(f => f.kind === "own");
  image.text(`L${scene.layer} ${scene.layerName}`, 30, 24, C.cyan);
  image.text(`EPOCH ${scene.epoch === null ? "?" : Math.round(scene.epoch * 100) / 100}S / LOCAL KM`, width - 565, 24, C.muted);
  image.text(`LAYER: OWN ${scene.detail.sourceCounts.own || 0} / CONTACTS ${scene.detail.sourceCounts.contact || 0} / BEARINGS ${scene.detail.sourceCounts.bearing || 0}`, 30, 56, C.muted, 2);
  image.text(`BOUNDARY ${kmText(scene.boundary.radiusKm)} KM`, width - 600, 56, C.cyan, 2);
  if (scene.boundary.ownOutsideCount) {
    const warning = `${scene.boundary.ownOutsideCount} OWN OUTSIDE BOUNDARY`;
    image.text(warning, width - 36 - warning.length * 12, 56, C.amber, 2);
  }
  image.clip = [area.left, area.top, area.right, area.bottom];
  const labels = [], omitted = { offscreen: 0, labels: 0 }, contactKeys = [], bodyMarkers = [], velocityArrows = [], bodyLabels = [];
  const label = (text, q, color, id, importance = 0, kind = null) => labels.push({ text, q, color, id, importance, kind });
  const baseGrid = 10 ** Math.floor(Math.log10((b.maxX - b.minX) / 8));
  const grid = [1, 2, 5, 10].map(n => n * baseGrid).find(n => n >= (b.maxX - b.minX) / 8);
  for (let x = Math.ceil(b.minX / grid) * grid, i = 0; x <= b.maxX && i < 100; x += grid, i++)
    image.line(project({ x, y: b.minY }), project({ x, y: b.maxY }), C.grid, 1);
  for (let y = Math.ceil(b.minY / grid) * grid, i = 0; y <= b.maxY && i < 100; y += grid, i++)
    image.line(project({ x: b.minX, y }), project({ x: b.maxX, y }), C.grid, 1);
  for (const f of scene.features.filter(f => ["boundary", "coverage", "path"].includes(f.kind))) {
    const q = position(f) ? project(f) : null;
    if (f.kind === "boundary") {
      const anchor = image.circle(q, f.radiusKm * scale, f.extraction ? C.green : C.cyan, 6);
      if (anchor) label("SYSTEM BOUNDARY", anchor, f.extraction ? C.green : C.cyan, f.id, 4);
    }
    if (f.kind === "coverage") {
      const start = -f.heading - f.width / 2, end = -f.heading + f.width / 2, r = f.radiusKm * scale;
      image.ellipse(q, r, r, 0, C.coverage, 0, start, end);
      if (f.width < Math.PI * 2) for (const a of [start, end]) image.line(q, { x: q.x + r * Math.cos(a), y: q.y + r * Math.sin(a) }, C.coverage, 1);
    }
    if (f.kind === "path") {
      for (const points of f.segments || [f.points])
        image.poly(points.map(project), f.state === "draft" || f.state === "sealed" ? C.green : C.path, 2, f.state === "draft" ? 8 : 0);
      for (const t of f.intent) { image.line(project(f.points.at(-1)), project(t), f.state === "draft" ? C.green : C.path, 1, 3);
        const end = project(t); if (onMap(end)) { image.sharedGlyph("relic-candidate", end, 18, C.path); } }
    }
  }
  for (const f of scene.features.filter(f => f.kind === "bearing")) {
    if (!position(f) || !finite(f.direction)) continue;
    const origin = project(f), length = Math.hypot(origin.x - midX, origin.y - midY) + Math.hypot(width, height) * 3;
    const angles = finite(f.angularSigma) && scene.overlays.uncertainty ?
      [f.direction - f.angularSigma, f.direction, f.direction + f.angularSigma] : [f.direction];
    const color = C.enemy;
    for (const a of angles) image.line(origin, { x: origin.x + length * Math.cos(a), y: origin.y - length * Math.sin(a) }, color, 1, 6);
    if (f.estimateCount) {
      const end = { x: origin.x + length * Math.cos(f.direction), y: origin.y - length * Math.sin(f.direction) };
      const anchor = image.line(origin, end, color, 1, 6);
      if (anchor) label(`${f.alias} +${f.estimateCount - 1} EST`, anchor, color, f.id);
    }
    if (onMap(origin) && f.id === scene.focusId) label(`${f.alias} ${ageText(f.age)} RANGE?`, origin, color, f.id);
  }
  const contactClusters = [];
  for (const f of scene.features.filter(f => f.kind === "contact").sort((a, b) =>
    Number(b.id === scene.focusId) - Number(a.id === scene.focusId) || (a.age ?? Infinity) - (b.age ?? Infinity))) {
    if (!position(f)) continue;
    const q = project(f), color = C.enemy;
    if (scene.overlays.uncertainty && f.envelope) {
      const e = f.envelope;
      image.poly([{ x: e.minX, y: e.minY }, { x: e.minX, y: e.maxY }, { x: e.maxX, y: e.maxY },
        { x: e.maxX, y: e.minY }, { x: e.minX, y: e.minY }].map(project), color, 1, 4);
    }
    if (scene.overlays.uncertainty && f.uncertainty) image.ellipse(q, f.uncertainty.major * scale,
      f.uncertainty.minor * scale, -f.uncertainty.angle, color, 4);
    if (!onMap(q)) { omitted.offscreen++; continue; }
    const cluster = contactClusters.find(c => c.contacts[0].affiliation === f.affiliation && Math.hypot(c.q.x - q.x, c.q.y - q.y) < 48);
    if (cluster) cluster.contacts.push(f); else contactClusters.push({ q, contacts: [f] });
  }
  for (const f of scene.features.filter(f => ["body", "gateway"].includes(f.kind))) {
    const q = project(f);
    if (f.kind === "gateway") {
      if (!onMap(q)) { omitted.offscreen++; continue; }
      image.sharedGlyph(f.glyph, q, 10, C.amber);
      if (f.id === scene.focusId) label(f.id, q, C.amber, f.id);
      continue;
    }
    const r = Math.max(f.site ? 18 : 11, finite(f.radiusKm) ? f.radiusKm * scale : 0);
    if (q.x + r < area.left || q.x - r > area.right || q.y + r < area.top || q.y - r > area.bottom) {
      omitted.offscreen++; continue;
    }
    const clipped = q.x - r < area.left || q.x + r > area.right || q.y - r < area.top || q.y + r > area.bottom;
    let anchor = q;
    if (clipped) {
      const distances = [q.x - area.left, area.right - q.x, q.y - area.top, area.bottom - q.y];
      const edge = distances.indexOf(Math.min(...distances));
      anchor = { x: Math.max(area.left + 14, Math.min(area.right - 14, q.x)),
        y: Math.max(area.top + 14, Math.min(area.bottom - 14, q.y)) };
      if (edge === 0) anchor.x = area.left + 14;
      if (edge === 1) anchor.x = area.right - 14;
      if (edge === 2) anchor.y = area.top + 14;
      if (edge === 3) anchor.y = area.bottom - 14;
    }
    const cluster = !clipped && bodyMarkers.find(c => !c.edgeIndicator &&
      (c.feature.glyph === "star") === (f.glyph === "star") && Math.hypot(c.q.x - anchor.x, c.q.y - anchor.y) < 24);
    if (cluster) {
      cluster.members.push(f);
      if (f.id === scene.focusId || (f.site && !cluster.feature.site && cluster.feature.id !== scene.focusId)) {
        cluster.feature = f; cluster.q = anchor;
      }
    } else bodyMarkers.push({ feature: f, members: [f], q: anchor, edgeIndicator: clipped });
  }
  for (const marker of bodyMarkers) {
    const f = marker.feature;
    const name = f.name + (marker.members.length > 1 ? ` +${marker.members.length - 1}` : "") +
      (marker.edgeIndicator ? " EDGE" : "");
    label(f.site || f.id === scene.focusId ? [name.toUpperCase(), f.id] : name,
      marker.q, f.site ? C.site : C.amber, f.id, 4, "body");
  }
  const clusters = [];
  for (const f of ownFeatures) {
    const q = project(f);
    if (!onMap(q)) { omitted.offscreen++; continue; }
    const cluster = clusters.find(c => Math.hypot(c.q.x - q.x, c.q.y - q.y) < 24);
    if (cluster) cluster.ships.push(f); else clusters.push({ q, ships: [f] });
  }
  for (const cluster of clusters) {
    const f = cluster.ships[0], q = cluster.q;
    image.glyph("own", q, C.own, -Math.atan2(f.vy || 0, f.vx || 0));
    if (cluster.ships.length > 1) image.sharedGlyph("relic-candidate", q, 20, C.own);
    label(cluster.ships.slice(0, 3).map(s => s.id).join(",") + (cluster.ships.length > 3 ? ` +${cluster.ships.length - 3}` : ""), q, C.ink, f.id, 3);
    const moving = cluster.ships.find(s => s.outsideBoundary && finite(s.radialVelocity) && Math.hypot(s.vx, s.vy) > 0);
    if (moving) {
      const speed = Math.hypot(moving.vx, moving.vy), dx = moving.vx / speed, dy = -moving.vy / speed;
      let length = 64;
      for (const [delta, room] of [[dx, dx >= 0 ? area.right - q.x - 10 : q.x - area.left - 10],
        [dy, dy >= 0 ? area.bottom - q.y - 10 : q.y - area.top - 10]])
        if (delta) length = Math.min(length, Math.max(0, room / Math.abs(delta)));
      const end = { x: q.x + length * dx, y: q.y + length * dy };
      image.line(q, end, C.cyan, 3);
      image.poly([{ x: end.x - 9 * dx - 6 * dy, y: end.y - 9 * dy + 6 * dx }, end,
        { x: end.x - 9 * dx + 6 * dy, y: end.y - 9 * dy - 6 * dx }], C.cyan, 3);
      const motion = moving.radialVelocity > 0 ? "OUTWARD" : moving.radialVelocity < 0 ? "INWARD" : "TANGENTIAL";
      const shared = cluster.ships.every(s => Math.hypot(s.vx - moving.vx, s.vy - moving.vy) < .01);
      label(`${shared ? "" : moving.id + " "}V ${Math.round(speed * 100) / 100} KM/S ${motion}`, end, C.cyan, `velocity:${moving.id}`, 3);
      velocityArrows.push({ id: moving.id, startPx: q, endPx: end, speedKmS: speed, motion,
        model: "current-velocity-bearing; arrow-length-not-displacement" });
    }
    if (f.state === "sealed") {
      image.poly([{ x: q.x + 14, y: q.y - 2 }, { x: q.x + 14, y: q.y + 7 }, { x: q.x + 25, y: q.y + 7 },
        { x: q.x + 25, y: q.y - 2 }, { x: q.x + 14, y: q.y - 2 }], C.green);
      image.ellipse({ x: q.x + 20, y: q.y - 3 }, 4, 6, 0, C.green, 0, Math.PI, Math.PI * 2);
    }
  }
  for (const cluster of contactClusters) {
    const f = cluster.contacts[0], q = cluster.q, color = C.enemy;
    const overlapping = clusters.some(c => Math.hypot(c.q.x - q.x, c.q.y - q.y) < 36) ||
      bodyMarkers.some(c => Math.hypot(c.q.x - q.x, c.q.y - q.y) < 36);
    cluster.glyphRadiusPx = overlapping ? 32 : 10;
    if (!overlapping) image.glyph(f.affiliation, q, color);
    else image.sharedGlyph("relic-fix", q, 32, color);
    const newest = cluster.contacts.reduce((a, b) => (b.age ?? Infinity) < (a.age ?? Infinity) ? b : a);
    cluster.newest = newest;
    cluster.count = cluster.contacts.reduce((n, f) => n + (f.estimateCount || 1), 0);
    label(`${f.alias}${cluster.count > 1 ? ` +${cluster.count - 1} EST` : ""} ${newest.model === "constant-velocity-estimate" ? "CV " : ""}${ageText(newest.age)}`,
      q, color, f.id, 2, "contact");
    contactKeys.push({ alias: f.alias, id: f.id, ageSeconds: f.age, measurementEpoch: f.epoch, stateEpoch: f.stateEpoch, model: f.model, glyph: f.glyph,
      position: [f.x, f.y], uncertaintyKm: f.uncertainty ? [f.uncertainty.major, f.uncertainty.minor] : null,
      ...(f.estimateCount ? { estimateCount: f.estimateCount, aggregation: f.aggregation } : {}) });
  }
  image.clip = [0, 0, width - 1, height - 1];
  const occupied = clusters.map(c => [c.q.x - 24, c.q.y - 24, c.q.x + 24, c.q.y + 24]);
  occupied.push([width - 185, 90, width - 36, 138]);
  for (const c of contactClusters) {
    const r = c.glyphRadiusPx + 4; occupied.push([c.q.x - r, c.q.y - r, c.q.x + r, c.q.y + r]);
  }
  for (const f of scene.features.filter(f => f.kind === "gateway" && position(f))) {
    const q = project(f); if (onMap(q)) occupied.push([q.x - 18, q.y - 18, q.x + 18, q.y + 18]);
  }
  for (const marker of bodyMarkers) {
    const q = marker.q; occupied.push([q.x - 20, q.y - 20, q.x + 20, q.y + 20]);
  }
  const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  const priority = l => l.id === scene.focusId ? 5 : l.importance;
  labels.sort((a, b) => priority(b) - priority(a));
  let labelCount = 0;
  const labelledIds = [];
  for (const l of labels) {
    const lines = Array.isArray(l.text) ? l.text.map(t => t.slice(0, 35)) : [l.text.toUpperCase().slice(0, 35)];
    const w = Math.max(...lines.map(t => t.length)) * 18, h = lines.length * 26 - 1;
    const offsets = [44, 90, 140].flatMap(distance => [-h - 7, 14, -h - 45, 52, -h - 85, 92, -h - 125, 132]
      .flatMap(y => [[distance, y], [-w - distance, y]]));
    const candidates = offsets.map(([dx, dy]) => [l.q.x + dx, l.q.y + dy, l.q.x + dx + w, l.q.y + dy + h]);
    if (l.kind === "body") for (let y = area.top + 12; y + h + 3 <= area.bottom; y += h + 13)
      for (const x of [area.left + 12, area.right - w - 12]) candidates.push([x, y, x + w, y + h]);
    const candidate = candidates
      .find(r => r[0] >= area.left && r[2] <= area.right && r[1] >= area.top && r[3] <= area.bottom &&
        !occupied.some(o => overlap(o, r)));
    if (!candidate || (labelCount >= 28 && l.kind !== "body")) {
      if (l.kind === "body") throw invalid("focus", "Visible body labels cannot fit this map.",
        "Request large size or focus on the body/site ID; no unlabelled body image was published.");
      omitted.labels++; continue;
    }
    if (l.kind === "body") {
      const marker = bodyMarkers.find(c => c.feature.id === l.id), f = marker.feature, q = marker.q;
      if (marker.edgeIndicator) {
        const heading = Math.atan2(q.y - midY, q.x - midX);
        image.poly([{ x: q.x + Math.cos(heading) * 8, y: q.y + Math.sin(heading) * 8 },
          { x: q.x + Math.cos(heading + 2.4) * 8, y: q.y + Math.sin(heading + 2.4) * 8 },
          { x: q.x + Math.cos(heading - 2.4) * 8, y: q.y + Math.sin(heading - 2.4) * 8 }], C.amber, 2, 0, true);
      } else {
        if (finite(f.radiusKm) && f.radiusKm * scale > 12) image.ellipse(q, f.radiusKm * scale, f.radiusKm * scale, 0, C.amber);
        image.sharedGlyph(f.glyph, q, 11, C.amber);
        if (f.site) image.sharedGlyph("relic-fix", q, 18, C.site);
      }
      bodyLabels.push({ id: f.id, name: f.name, lines, positionPx: { x: candidate[0], y: candidate[1] } });
    }
    const [x, y] = candidate;
    image.rect(x - 3, y - 3, w + 6, h + 6, C.bg);
    lines.forEach((text, i) => image.text(text, x, y + i * 26, l.color, 3, Array.isArray(l.text)));
    image.line(l.q, { x: Math.max(x, Math.min(x + w, l.q.x)), y: y + 10 }, C.muted, 1);
    occupied.push(candidate); labelCount++; labelledIds.push(l.id);
  }
  const bar = 10 ** Math.floor(Math.log10(160 / scale)), barWidth = bar * scale;
  image.line({ x: 36, y: footer - 13 }, { x: 36 + barWidth, y: footer - 13 }, C.ink, 3);
  image.text(`${kmText(bar)} KM`, 46 + barWidth, footer - 22, C.ink, 2);
  image.text(`CENTER ${kmText(cx)},${kmText(cy)} KM`, width - 455, footer - 22, C.muted, 2);
  image.text("+Y NORTH", width - 180, 96, C.muted, 2);
  image.text("+X EAST", width - 150, 119, C.muted, 2);
  image.line({ x: 30, y: footer + 8 }, { x: width - 30, y: footer + 8 }, C.grid, 1);
  const colors = [C.own, C.enemy, C.amber, C.site, C.enemy];
  scene.legend.forEach(([kind, name], i) => {
    const x = 42 + (i % 3) * (width / 3), y = footer + 37 + Math.floor(i / 3) * 39;
    image.glyph(kind, { x, y: y + 8 }, colors[i]); image.text(name, x + 24, y, C.ink, 2);
  });
  image.line({ x: 36, y: footer + 113 }, { x: 100, y: footer + 113 }, C.path, 3);
  image.text("STANDING", 110, footer + 104, C.muted, 2);
  image.line({ x: 275, y: footer + 113 }, { x: 340, y: footer + 113 }, C.green, 3, 8);
  image.text("DRAFT", 350, footer + 104, C.green, 2);
  image.text("LOCK=SEALED / DOTTED=GOAL / V=VELOCITY / GREEN=EXTRACT", 455, footer + 104, C.muted, 2);
  scene.notes.slice(0, 4).forEach((note, i) => image.text(note, 36, footer + 140 + i * 22, C.muted, 2));
  const png = image.png();
  if (png.length > MAX_PNG_BYTES) throw invalid("size", "Map exceeds the 300 KiB image limit.",
    "Request standard size and fewer overlays or a narrower focus; no game evidence was discarded.");
  return { png, omitted, labelledIds, clusters: clusters.map(c => c.ships.map(s => s.id)),
    velocityArrows, bodyLabels, bodyKeys: bodyMarkers.map(c => ({ id: c.feature.id, name: c.feature.name,
      ids: c.members.map(f => f.id), count: c.members.length, edgeIndicator: c.edgeIndicator })),
    contactClusters: contactClusters.map(c => ({ alias: c.contacts[0].alias, id: c.contacts[0].id,
      ids: c.contacts.flatMap(f => f.memberIds || [f.id]).slice(0, 128), count: c.count, affiliation: c.contacts[0].affiliation,
      omittedMemberKeys: Math.max(0, c.count - Math.min(128, c.contacts.reduce((n, f) => n + (f.memberIds?.length || 1), 0))),
      newestAgeSeconds: c.newest.age, newestEpoch: c.newest.epoch, centerPx: c.q, glyphRadiusPx: c.glyphRadiusPx,
      oldestAgeSeconds: c.contacts.every(f => finite(f.estimateCount ? f.oldestAge : f.age)) ?
        Math.max(...c.contacts.map(f => f.estimateCount ? f.oldestAge : f.age)) : null,
      labelled: labelledIds.includes(c.contacts[0].id) })),
    contactKeys: contactKeys.filter(k => labelledIds.includes(k.id)).slice(0, 12) };
}
// Count this plain client projection without repeatedly encoding it. ResultStore
// owns the final JSON encoding; image bytes travel separately.
function captionSize(value) {
  if (value == null) return 4;
  if (typeof value === "number") return finite(value) ? String(value).length : 4;
  if (typeof value === "boolean") return value ? 4 : 5;
  if (typeof value === "string") {
    let bytes = Buffer.byteLength(value) + 2;
    for (let i = 0; i < value.length; i++) {
      const c = value.charCodeAt(i);
      if (c === 34 || c === 92) bytes++;
      else if (c < 32) bytes += [8, 9, 10, 12, 13].includes(c) ? 1 : 5;
      else if (c >= 0xd800 && c <= 0xdbff) {
        const next = value.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) i++; else bytes += 3;
      } else if (c >= 0xdc00 && c <= 0xdfff) bytes += 3;
    }
    return bytes;
  }
  if (Array.isArray(value)) return 2 + Math.max(0, value.length - 1) + value.reduce((n, v) => n + captionSize(v), 0);
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return 2 + Math.max(0, entries.length - 1) + entries.reduce((n, [key, v]) => n + captionSize(key) + 1 + captionSize(v), 0);
}
function createTool({ readView, readDraft = () => null, readPreview = () => null, readSealed = () => null, phase = "planning" }) {
  const images = new WeakMap();
  const toolSchema = phase === "deployment" ? object({ ...Object.fromEntries(Object.entries(inputSchema.properties)
    .filter(([key]) => ["layer", "focus", "size"].includes(key))),
    overlays: object(Object.fromEntries(["gateways", "sites", "extraction"].map(key => [key, { type: "boolean" }]))) }) : inputSchema;
  return {
    description: phase === "deployment" ? "Private assembly map: public sites, bodies, gateways and own deployment geometry. Focus by public ID or coordinates." :
      "For spatial reasoning (routes, coverage, intercepts, escort placement), call map. Private PNG. Without previewId, paths are kinematic/no-gravity/no-guidance sketches; validate/preview the full strike horizon, and stage beside a blocking body if needed. lookup:{alias:'T16',snapshotId} returns current receiver addresses/age without another image; labels are snapshot-local, not hull identities.",
    inputSchema: toolSchema, resultBytes: 4096,
    async call(args = {}) {
      Commands.validate(args, toolSchema);
      const view = await readView(), draft = await readDraft();
      if (args.lookup) {
        if (args.lookup.snapshotId !== Play.snapshot(view)) throw invalid("lookup.snapshotId",
          "Map aliases belong to a different observation snapshot.", "Call map again; use its snapshotId with the new alias.");
        const index = /^[TB][1-9]\d*$/.test(args.lookup.alias) ? Number(args.lookup.alias.slice(1)) - 1 : -1;
        const contact = Number.isSafeInteger(index) && view.contacts[index];
        const feature = contact && contactFeature(view, contact, index);
        if (!feature || feature.alias !== args.lookup.alias) throw invalid("lookup.alias", "No delivered contact has this snapshot-local map alias.",
          "Use the current map contactKeys or inspect contact facet:lookup.");
        return { snapshotId: Play.snapshot(view), alias: feature.alias, contactId: feature.id,
          receiverId: feature.receiverId, ...Play.inspect(view, { kind: "contact", id: feature.id,
            ...(feature.receiverId ? { shipId: feature.receiverId } : {}), facet: "lookup" }).data };
      }
      const preview = args.previewId ? await readPreview(args.previewId) : null;
      if (args.alternative && !args.previewId) throw invalid("alternative", "alternative requires previewId.", "Use preview_draft and specify its previewId, or omit alternative.");
      const scene = buildScene(view, args, { draft, preview, sealedCommand: await readSealed() }), rendered = render(scene);
      const counts = {};
      for (const f of scene.features) counts[f.kind] = (counts[f.kind] || 0) + 1;
      const result = { mapId: crypto.randomUUID(), snapshotId: scene.snapshotId, epoch: scene.epoch, layer: scene.layer,
        size: scene.size, image: { mimeType: "image/png", bytes: rendered.png.length, maxBytes: MAX_PNG_BYTES,
          delivery: "separate-binary-content; not-JSON-text-or-ResultStore-pages" },
        caption: `L${scene.layer} ${scene.layerName}. Own exact; contacts at evidence epoch, not current truth. Gateways are amber paired chevrons, not ships. Public starting sites do not reveal occupancy.`,
        boundsKm: scene.viewportKm, counts, detail: scene.detail, boundary: scene.boundary, notes: scene.notes, omitted: rendered.omitted,
        ownClusters: rendered.clusters.slice(0, 12), omittedClusterKeys: Math.max(0, rendered.clusters.length - 12),
        contactKeys: rendered.contactKeys,
        routeAssessment: { model: preview ? "stored-numerical-own-forecast" : "kinematic-order-sketch",
          publicGravityAndGuidance: !!preview, horizonSeconds: preview ?
            (preview.result.alternatives?.find(a => a.name === args.alternative)?.forecast ?? preview.result).horizon ?? null :
            args.horizonSeconds ?? 600,
          recovery: view.source.phase === "deployment" ?
            "Inspect map facet:deployment for assembly geometry; edit the fleet with draft_edit, validate, record fleet_fit, then seal_draft." :
            "Use preview_draft with the authored strike horizon, then map({previewId}). Validation searches public-surface-clear arcs across that horizon; a short clear sketch is not a feasible strike. If all arcs hit a body, stage with a waypoint/orbit beside its limb before strike; validate the complete sequence." },
        contactClusters: rendered.contactClusters.slice(0, 12).map(c => ({ ...c, ids: c.ids.slice(0, 12),
          omittedMemberKeys: Math.max(0, c.count - Math.min(c.ids.length, 12)) })),
        omittedContactClusterKeys: Math.max(0, rendered.contactClusters.length - 12), bodyKeys: rendered.bodyKeys,
        velocityArrows: rendered.velocityArrows.slice(0, 12),
        siteKeys: scene.features.filter(f => f.site).map(f => ({ id: f.id, name: f.name,
          knowledge: f.site.knowledge, labelled: rendered.labelledIds.includes(f.id) })),
        ...(scene.overlays.coverage ? { coverageModel: { radiusKm: args.coverageRadiusKm ?? Play.nominalCoverage.radiusKm,
          meaning: "nominal-current-heading/FOV; not-detection-range" } } : {}),
        fallback: { representation: "text-spatial-index", recovery: "If image content is unavailable, inspect map/ship/contact IDs for exact local coordinates, age and uncertainty; call map with focus for readable detail." } };
      const omittedIndices = {};
      for (const cluster of result.ownClusters) if (cluster.length > 12) {
        omittedIndices.ownMembers = (omittedIndices.ownMembers || 0) + cluster.length - 12;
        cluster.length = 12;
      }
      result.omittedIndices = omittedIndices;
      for (const key of ["contactClusters", "contactKeys", "velocityArrows", "bodyKeys", "ownClusters", "siteKeys"]) {
        const minimum = ["contactKeys", "bodyKeys", "ownClusters", "siteKeys"].includes(key) ? 1 : 0;
        while (result[key].length > minimum && captionSize(result) > 4096) {
          result[key].pop(); omittedIndices[key] = (omittedIndices[key] || 0) + 1;
          if (key === "contactClusters") result.omittedContactClusterKeys++;
          if (key === "ownClusters") result.omittedClusterKeys++;
        }
      }
      // Do not retain PNGs on disk or put base64 in model text/durable pages.
      images.set(result, rendered.png);
      return result;
    },
    async binary(value, { signal } = {}) {
      signal?.throwIfAborted();
      if (value.alias && !value.mapId) return [];
      const png = images.get(value);
      if (!png) throw invalid("mapId", "Map binary no longer belongs to this invocation.", "Repeat the read-only map call for a fresh view.");
      images.delete(value);
      return [{ type: "image", mimeType: "image/png", data: png.toString("base64") }];
    },
  };
}
module.exports = { createTool, buildScene, render, inputSchema, glyphs, MAX_PNG_BYTES };
