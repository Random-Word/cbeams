"use strict";
const key = (a, b) => [a.id, b.id].sort().join("|");
function eligible(a, b, rules) {
  return a !== b && a.side === b.side && a.alive && b.alive && a.inventory.length > 0 && b.inventory.length > 0 &&
    (a.layer ?? 0) === (b.layer ?? 0) && Math.hypot(a.x - b.x, a.y - b.y) <= rules.dockRange &&
    Math.hypot(a.vx - b.vx, a.vy - b.vy) <= rules.dockSpeed;
}
function join(w, a, b, { ships = w.ships } = {}) {
  const ids = new Set([a.localFleetId, b.localFleetId].filter(Boolean));
  const id = [...ids].sort()[0] || `${a.side}-local-${[a.id, b.id].sort()[0]}`;
  for (const ship of ships)
    if (ship.side === a.side && (ship === a || ship === b || ids.has(ship.localFleetId))) ship.localFleetId = id;
  return id;
}
function pairs(w, { ships = w.ships } = {}) {
  const fleets = new Map(), result = [];
  for (const s of ships) if (s.localFleetId && s.alive && s.inventory.length) {
    const id = `${s.side}:${s.localFleetId}`;
    if (!fleets.has(id)) fleets.set(id, []);
    fleets.get(id).push(s);
  }
  for (const ships of fleets.values())
    for (let i = 0; i < ships.length; i++) for (let j = i + 1; j < ships.length; j++) result.push([ships[i], ships[j]]);
  return result;
}
function before(w, rules, options = {}) {
  if (options.ships) options = { ...options, ships: [...options.ships] };
  w.localCouplings ||= {};
  const active = new Set();
  for (const [a, b] of pairs(w, options)) {
    const id = key(a, b); active.add(id);
    const entry = w.localCouplings[id] ||= { since: null };
    entry.before = eligible(a, b, rules);
    if (!entry.before) entry.since = null;
  }
  if (options.ships) {
    const ships = [...options.ships];
    for (let i = 0; i < ships.length; i++) for (let j = i + 1; j < ships.length; j++) {
      const id = key(ships[i], ships[j]);
      if (!active.has(id)) delete w.localCouplings[id];
    }
  } else for (const id of Object.keys(w.localCouplings)) if (!active.has(id)) delete w.localCouplings[id];
}
function step(w, dt, rules, { at = w.time, ...options } = {}) {
  for (const [a, b] of pairs(w, options)) {
    const entry = w.localCouplings?.[key(a, b)];
    if (!entry) continue;
    entry.since = entry.before && eligible(a, b, rules) ? entry.since ?? at - dt : null;
  }
}
function status(w, a, b, rules, { at = w.time } = {}) {
  const sameFleet = !!a.localFleetId && a.localFleetId === b.localFleetId && a.side === b.side;
  const geometry = eligible(a, b, rules), since = w.localCouplings?.[key(a, b)]?.since;
  const dwell = sameFleet && geometry && since != null ? Math.max(0, at - since) : 0;
  return { shipId: b.id, sameFleet, distance: Math.hypot(a.x - b.x, a.y - b.y),
    relativeSpeed: Math.hypot(a.vx - b.vx, a.vy - b.vy), dwell,
    ready: sameFleet && geometry && dwell + 1e-8 >= rules.dockDwell,
    status: !sameFleet ? "unassociated" : !geometry ? "separated" : dwell + 1e-8 >= rules.dockDwell ? "ready" : "coupling" };
}
function continuous(w, a, b, rules, { from, to, paths, since = null } = {}) {
  const invalid = message => { throw Object.assign(new Error(message), { code: "ADAPTIVE_COUPLING_GEOMETRY" }); };
  if (![from, to].every(Number.isFinite) || to < from ||
      since !== null && (!Number.isFinite(since) || since > from) || typeof paths?.poseAt !== "function" ||
      typeof paths.trajectoryKnots !== "function" || typeof paths.moduleHealthAt !== "function")
    invalid("Continuous coupling requires complete accepted physical paths and an ordered interval.");
  const inside = (x, y, endX, endY, limit) => {
    const dx = endX - x, dy = endY - y, aa = dx * dx + dy * dy, bb = 2 * (x * dx + y * dy),
      cc = x * x + y * y - limit * limit, discriminant = bb * bb - 4 * aa * cc;
    if (![aa, bb, cc, discriminant].every(Number.isFinite)) invalid("Coupling geometry overflowed its finite local interval.");
    if (aa === 0) return cc <= 0 ? [0, 1] : null;
    if (discriminant < 0) return null;
    const q = -.5 * (bb + (bb < 0 ? -1 : 1) * Math.sqrt(discriminant));
    const roots = q === 0 ? [-bb / (2 * aa), -bb / (2 * aa)] : [q / aa, cc / q];
    const left = Math.max(0, Math.min(...roots)), right = Math.min(1, Math.max(...roots));
    return right >= left ? [left, right] : null;
  };
  const sample = (ship, at) => {
    const pose = paths.poseAt(ship.id, at), health = paths.moduleHealthAt(ship.id, at);
    if (!["x", "y", "vx", "vy"].every(key => Number.isFinite(pose?.[key])) || !Array.isArray(health))
      invalid("A coupling path has no finite physical pose or module health.");
    return { ...pose, alive: pose.alive !== false && health.some(module => module.hp > 0) };
  };
  const histories = [paths.trajectoryKnots(a.id, from, to), paths.trajectoryKnots(b.id, from, to)];
  if (histories.some(knots => !Array.isArray(knots) || knots.some(at => !Number.isFinite(at) || at < from || at > to)))
    invalid("Coupling knots must describe the complete finite accepted interval.");
  const knots = [...new Set([from, to, ...histories.flat()])].sort((a, b) => a - b);
  let clock = since, firstReadyAt = null, discontinuities = 0;
  const rows = [];
  for (let index = 1; index < knots.length; index++) {
    const left = knots[index - 1], right = knots[index], a0 = sample(a, left), a1 = sample(a, right),
      b0 = sample(b, left), b1 = sample(b, right);
    const jump = [a0.layer ?? 0, b0.layer ?? 0].some((layer, i) =>
      layer !== ([a1, b1][i].layer ?? 0)) ||
      (a0.layerSegment ?? a0.segment ?? 0) !== (a1.layerSegment ?? a1.segment ?? 0) ||
      (b0.layerSegment ?? b0.segment ?? 0) !== (b1.layerSegment ?? b1.segment ?? 0);
    const middle = (left + right) / 2;
    const live = sample(a, middle).alive && sample(b, middle).alive && (a0.layer ?? 0) === (b0.layer ?? 0) && a.side === b.side;
    if (jump) discontinuities++;
    const range = !jump && live ? inside(a0.x - b0.x, a0.y - b0.y, a1.x - b1.x, a1.y - b1.y, rules.dockRange) : null;
    const speed = range ? inside(a0.vx - b0.vx, a0.vy - b0.vy, a1.vx - b1.vx, a1.vy - b1.vy, rules.dockSpeed) : null;
    const begin = range && speed ? Math.max(range[0], speed[0]) : Infinity;
    const end = range && speed ? Math.min(range[1], speed[1]) : -Infinity;
    if (begin > end) { clock = null; rows.push({ from: left, to: right, eligible: false }); continue; }
    const enteredAt = left + (right - left) * begin, leftAt = left + (right - left) * end;
    if (begin > 0) clock = null;
    clock ??= enteredAt;
    if (firstReadyAt === null && clock + rules.dockDwell <= leftAt) firstReadyAt = clock + rules.dockDwell;
    rows.push({ from: enteredAt, to: leftAt, eligible: true });
    if (end < 1) clock = null;
  }
  const endA = sample(a, to), endB = sample(b, to);
  if (!eligible({ ...a, ...endA }, { ...b, ...endB }, rules)) clock = null;
  return { since: clock, accountedAt: to, firstReadyAt, intervals: rows, discontinuities,
    basis: "accepted-piecewise-linear-positions-and-velocities" };
}
module.exports = { eligible, join, before, step, status, pairs, continuous };
