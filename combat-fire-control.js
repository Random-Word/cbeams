/*
 * Finite-light swept-circle fire control, friendly beam occlusion, active covariance,
 * and laser target policy. Extracted from combat-model.js.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CombatFireControl = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  function create(deps) {
    const {
      DEFAULTS, TAU, activeGeometry, beamRadius, clamp, integrateStep, predictIntercept,
      sweptCircle, wrapAngle, Physical, Targeting,
      matrix, contactEvidenceEpoch, contactMatchesId, contactSource, indistinguishableTracks,
      propagateTrack, propagateTrackInto, trackScratch,
    } = deps;
  function outsideFriendlyBeamEnvelope(origin, heading, fix, time, c) {
    // Only force-free, zero-gravity RK4 has a bounded constant speed here.
    // A configured game speed limit does not clamp this ephemeris integrator.
    if (c.mu !== 0 || !(c.c > 0)) return false;
    const age = Math.max(0, time - fix.epoch), duration = age + 2000 / c.c;
    const speed = Math.hypot(fix.vx, fix.vy), sigma = fix.positionSigma || 0;
    const acceleration = fix.accelerationBound || 0;
    const extent = fix.radius + 3 * beamRadius(2000, c.beamWaist, c.beamDivergence) +
      4 * sigma + 0.5 * acceleration * duration ** 2 + 1e-5;
    const values = [origin.x, origin.y, heading, fix.x, fix.y, fix.vx, fix.vy, fix.epoch, time,
      duration, speed, extent, sigma, acceleration, fix.radius];
    if (!values.every(Number.isFinite) || duration > 100000 || speed > 1000000 ||
      [extent, sigma, acceleration, fix.radius].some(x => x < 0)) return false;
    const x = origin.x + Math.cos(heading) * 2000, y = origin.y + Math.sin(heading) * 2000;
    const scale = Math.max(Math.abs(origin.x), Math.abs(origin.y), Math.abs(fix.x), Math.abs(fix.y), extent);
    if (scale > 1e12) return false;
    const travel = speed * duration, steps = Math.ceil(duration / 0.1) + 8;
    // Cover accumulated RK4/time-subtraction rounding and sweptCircle's
    // discriminant cancellation. Outside these finite bounds, keep the work.
    const padding = 1 + 128 * (Math.sqrt(Number.EPSILON) + Number.EPSILON * steps) *
      (scale + travel + extent + 2000);
    const reach = extent + travel + padding;
    return fix.x < Math.min(origin.x, x) - reach || fix.x > Math.max(origin.x, x) + reach ||
      fix.y < Math.min(origin.y, y) - reach || fix.y > Math.max(origin.y, y) + reach;
  }
  function friendlyFireNavigation(origin, heading, fixes, time, c, cache = new Map()) {
    const navigation = [];
    for (const fix of fixes) {
      if (c.rulesVersion >= 19 && fix.ended || fix.id === origin.id || (fix.layer ?? 0) !== (origin.layer ?? 0) ||
        outsideFriendlyBeamEnvelope(origin, heading, fix, time, c)) continue;
      let entry = cache.get(fix);
      if (!entry || entry.time !== time || entry.epoch !== fix.epoch || entry.mu !== c.mu ||
          entry.x !== fix.x || entry.y !== fix.y || entry.vx !== fix.vx || entry.vy !== fix.vy || entry.radius !== fix.radius) {
        let state = { ...fix }, left = Math.max(0, time - fix.epoch);
        while (left > 1e-9) { const h = Math.min(0.1, left); state = integrateStep(state, h, c.mu); left -= h; }
        entry = { time, epoch: fix.epoch, mu: c.mu, x: fix.x, y: fix.y, vx: fix.vx, vy: fix.vy, radius: fix.radius,
          navigation: { ...state, navigationAge: Math.max(0, time - fix.epoch) } };
        cache.set(fix, entry);
      }
      navigation.push(entry.navigation);
    }
    return navigation;
  }
  function withFriendlyFireNavigation(evaluate) {
    const owner = { cache: null };
    try { return evaluate(owner); }
    finally { owner.cache?.clear(); owner.cache = null; }
  }
  function friendlyBeamObstructions(origin, heading, friendlies, c) {
    const obstructions = [], horizon = 2000 / c.c;
    for (const friendly of friendlies) {
      if (c.rulesVersion >= 19 && friendly.ended || friendly.id === origin.id || (friendly.layer ?? 0) !== (origin.layer ?? 0)) continue;
      let state = { ...friendly }, elapsed = 0;
      while (elapsed < horizon - 1e-9) {
        const h = Math.min(0.1, horizon - elapsed), next = integrateStep(state, h, c.mu);
        const a = { x: origin.x + Math.cos(heading) * c.c * elapsed, y: origin.y + Math.sin(heading) * c.c * elapsed };
        const b = { x: origin.x + Math.cos(heading) * c.c * (elapsed + h), y: origin.y + Math.sin(heading) * c.c * (elapsed + h) };
        const uncertainty = friendly.positionSigma || 0;
        const maneuverEnvelope = 0.5 * (friendly.accelerationBound || 0) * ((friendly.navigationAge || 0) + elapsed + h) ** 2;
        const radius = friendly.radius + 3 * beamRadius(c.c * (elapsed + h), c.beamWaist, c.beamDivergence) + 4 * uncertainty + maneuverEnvelope + 1e-5;
        const crossing = sweptCircle(a, b, state, next, radius);
        if (crossing !== null) {
          const dx = state.x - a.x, dy = state.y - a.y;
          const dvx = next.x - state.x - (b.x - a.x), dvy = next.y - state.y - (b.y - a.y);
          const u = Math.max(0, Math.min(1, -(dx * dvx + dy * dvy) / (dvx * dvx + dvy * dvy || 1)));
          const x = state.x + u * (next.x - state.x) - origin.x, y = state.y + u * (next.y - state.y) - origin.y;
          const along = x * Math.cos(heading) + y * Math.sin(heading);
          const clearance = Math.abs(x * Math.sin(heading) - y * Math.cos(heading));
          const range = Math.hypot(x, y), originOverlap = range <= radius;
          obstructions.push({ friendlyId: friendly.id, delay: elapsed + h * crossing,
            knowledgeEpoch: friendly.epoch, protectedRadius: radius,
            alongKm: along, clearanceKm: clearance, requiredClearanceKm: radius,
            angularStatus: originOverlap ? "source-inside-protected-envelope" : "defined",
            actualAngleRadians: originOverlap ? null : Math.abs(wrapAngle(Math.atan2(y, x) - heading)),
            requiredAngleRadians: originOverlap ? null : Math.asin(Math.min(1, radius / range)),
            suggestedSeparationKm: Math.ceil(Math.max(0, radius - clearance) + 1),
            reason: c.rulesVersion >= 19 ?
              "Exact current allied kinematics intersect the swept beam envelope; future motion is a coast forecast." :
              "Declared initial-friendly gravity-coast ephemeris intersects the swept beam envelope; no remote truth or kill update." });
          break;
        }
        state = next; elapsed += h;
      }
    }
    return obstructions;
  }
  function friendlyBeamDiagnostic(obstruction, contactId, at) {
    const age = Number.isFinite(obstruction.knowledgeEpoch) ? Math.max(0, at - obstruction.knowledgeEpoch) : null;
    return { status: "no-solution", reason: "friendly-beam-obstruction", contactId,
      blocker: { kind: "friendly-hull", id: obstruction.friendlyId, evidenceEpoch: obstruction.knowledgeEpoch, evidenceAge: age },
      relation: { at, ...obstruction },
      recovery: `Move ${obstruction.friendlyId} laterally at least ${obstruction.suggestedSeparationKm} km farther from this firing line, ` +
        "or change the shooter's line/target; then preview again. Representative swept-envelope geometry, not a future clearance guarantee." +
        (age > 60 ? ` Its last delivered navigation fix is ${Math.round(age)} s old; restore beacon contact (same layer) to refresh it.` : "") };
  }
  function beamCaptureFraction(radius, offset, width) {
    return (1 - Math.exp(-2 * radius ** 2 / width ** 2)) * Math.exp(-2 * Math.max(0, offset - radius) ** 2 / width ** 2);
  }
  function occlusionRecovery(observer, intercept, obstacle) {
    const center = obstacle.from, radius = obstacle.radius;
    const dx = intercept.x - center.x, dy = intercept.y - center.y, distance = Math.hypot(dx, dy);
    if (!(distance > radius)) return { basis: "delivered-estimate/public-geometry forecast",
      status: "estimate-inside-body", action: "Refresh the target estimate before plotting a clear line." };
    const r = Math.max(radius + 10, Math.hypot(observer.x - center.x, observer.y - center.y));
    const targetAngle = Math.atan2(dy, dx), ownAngle = Math.atan2(observer.y - center.y, observer.x - center.x);
    const horizon = Math.acos(Math.min(1, radius / r)) + Math.acos(radius / distance);
    const limit = Math.max(0, horizon - .02), delta = wrapAngle(ownAngle - targetAngle);
    const angle = targetAngle + Math.sign(delta || 1) * Math.min(Math.abs(delta), limit);
    return { basis: "delivered-estimate/public-geometry forecast", status: "geometric-waypoint",
      point: { x: center.x + r * Math.cos(angle), y: center.y + r * Math.sin(angle), layer: observer.layer ?? 0 },
      aroundBodyId: obstacle.id, phaseChangeRadians: wrapAngle(angle - ownAngle),
      action: "Preview a route toward this near-limb point; frozen body/target geometry only, not a safe trajectory or fire guarantee." };
  }
  function laserSolutionOcclusion(observer, target, intercept, time, rules, knowledge = {}) {
    const indistinguishableContacts = [];
    const tolerance = 1e-7, targetRadius = target.observedExtent > 0 ? target.observedExtent : rules.assumedTargetRadius;
    const heading = intercept.heading, direction = { x: Math.cos(heading), y: Math.sin(heading) };
    const point = delay => ({ x: observer.x + direction.x * rules.c * delay,
      y: observer.y + direction.y * rules.c * delay });
    const pose = (q, at) => ({ x: q.x + (q.vx || 0) * (at - q.epoch),
      y: q.y + (q.vy || 0) * (at - q.epoch) });
    const entry = sweptCircle(observer, point(intercept.delay), pose(target, time),
      pose(target, time + intercept.delay), targetRadius || 0);
    const horizon = intercept.delay * (entry ?? 1);
    const endpoint = point(horizon), minX = Math.min(observer.x, endpoint.x), maxX = Math.max(observer.x, endpoint.x),
      minY = Math.min(observer.y, endpoint.y), maxY = Math.max(observer.y, endpoint.y);
    // Lean blocker records: only the geometry and identity the sweep reads, not copies of whole contacts.
    const known = [], distant = [], layer = observer.layer ?? 0;
    const admit = (q, blockerKind, radius) => {
      const vx = q.vx ?? 0, vy = q.vy ?? 0;
      if (q.id === observer.id || (q.layer ?? 0) !== layer || !Number.isFinite(q.x) || !Number.isFinite(q.y) ||
          !Number.isFinite(q.epoch) || !Number.isFinite(radius) || !Number.isFinite(vx) || !Number.isFinite(vy) ||
          q.epoch > time || Number.isFinite(q.deliveredAt) && q.deliveredAt > time) return;
      const x = q.x + vx * (time - q.epoch), y = q.y + vy * (time - q.epoch),
        zX = q.x + vx * (time + horizon - q.epoch), zY = q.y + vy * (time + horizon - q.epoch),
        margin = radius + tolerance;
      if (Math.max(x, zX) < minX - margin || Math.min(x, zX) > maxX + margin ||
          Math.max(y, zY) < minY - margin || Math.min(y, zY) > maxY + margin) return;
      return { id: q.id, x: q.x, y: q.y, vx: q.vx, vy: q.vy, epoch: q.epoch, radius, blockerKind,
        positionSigma: q.positionSigma };
    };
    const indistinguishable = knowledge.indistinguishable || indistinguishableTracks;
    const knowledgeContacts = knowledge.contacts || [];
    const isBubble = Targeting.isBubbleScoped(knowledgeContacts);
    const matchOwner = isBubble ? observer.id : undefined;
    for (let i = 0; i < knowledgeContacts.length; i++) {
      const q = knowledgeContacts[i];
      if (q.mergedInto || q.kind !== "track" || (q.layer ?? 0) !== layer || !(q.epoch <= time) ||
        (!isBubble && q.ownerId && q.ownerId !== observer.id) ||
        Number.isFinite(q.deliveredAt) && q.deliveredAt > time ||
        q === target || q.id === target.id ||
        target.observationId && q.observationId === target.observationId ||
        contactMatchesId(target, q.id, false, matchOwner)) continue;
      const blocker = admit(q, "delivered-contact", q.observedExtent > 0 ? q.observedExtent : rules.assumedTargetRadius);
      if (!blocker) { distant.push(q); continue; }
      if (indistinguishable(target, q, time)) { indistinguishableContacts.push(q); continue; }
      known.push(blocker);
    }
    for (const q of knowledge.friendlies || []) {
      const blocker = admit(q, "friendly-navigation", q.radius > 0 ? q.radius : rules.assumedTargetRadius);
      if (blocker) known.push(blocker);
    }
    let elapsed = 0;
    while (elapsed < horizon) {
      const h = Math.min(rules.dt || .05, horizon - elapsed);
      if (!(h > 0) || elapsed + h === elapsed) break;
      const start = time + elapsed, end = start + h, a = point(elapsed), z = point(elapsed + h);
      const obstacles = [...(knowledge.obstacles?.(start, end, observer.layer ?? 0, { from: a, to: z }) || [])];
      if (rules.centralRadius > 0) obstacles.push({ id: "central-body", layer: 0, radius: rules.centralRadius,
        from: { x: 0, y: 0 }, to: { x: 0, y: 0 } });
      const intersections = [];
      for (const q of obstacles) {
        if ((q.layer ?? 0) !== (observer.layer ?? 0) || !(q.radius > 0)) continue;
        const f = sweptCircle(a, z, q.from, q.to, q.radius + tolerance);
        if (f !== null) intersections.push({ f, kind: "public-body", id: q.id, geometry: q });
      }
      for (const q of known) {
        const f = sweptCircle(a, z, pose(q, start), pose(q, end), q.radius + tolerance);
        if (f !== null) intersections.push({ f, kind: q.blockerKind, id: q.id, evidenceEpoch: q.epoch,
          positionSigma: q.positionSigma ?? null });
      }
      intersections.sort((a, b) => a.f - b.f || a.kind.localeCompare(b.kind) || String(a.id).localeCompare(String(b.id)));
      if (intersections.length) {
        const { f, geometry, ...blocker } = intersections[0], delay = elapsed + h * f;
        if (rules.c * (horizon - delay) > tolerance)
          return { status: "no-solution", reason: "target-occluded", blocker: { ...blocker, delay,
            distance: rules.c * delay }, relation: { at: time, from: { x: observer.x, y: observer.y },
              estimate: { x: intercept.x, y: intercept.y }, limb: point(delay), layer: observer.layer ?? 0 },
            ...(geometry ? { recoveryForecast: occlusionRecovery(observer, intercept, geometry) } : {}),
            recovery: "Wait for a clear line of sight or change geometry. A non-allied delivered interposer may be engaged through its own eligible solution; authenticated friendly hulls and public bodies always block." };
      }
      elapsed += h;
    }
    // Clear-solution metadata still names off-beam duplicate hypotheses in picture order.
    for (const q of distant) if (indistinguishable(target, q, time)) indistinguishableContacts.push(q);
    let indistinguishableContactIds = indistinguishableContacts;
    if (indistinguishableContacts.length) {
      const matches = new Set(indistinguishableContacts);
      indistinguishableContactIds = (knowledge.contacts || []).filter(q => matches.has(q)).map(q => q.id);
    }
    return { status: "clear", ...(indistinguishableContactIds.length ? { indistinguishableContactIds } : {}),
      basis: "Public geometry and this receiver's delivered constant-velocity hull estimates only; unknown obstacles and future manoeuvres remain unchecked." };
  }
  function laserInterposer(visibility, contacts) {
    if (visibility?.status !== "no-solution" || visibility.blocker?.kind !== "delivered-contact") return null;
    const blockerId = visibility.blocker.id;
    let contact = null;
    for (let i = 0; i < contacts.length; i++) {
      const q = contacts[i];
      if (!q.mergedInto && !q.supersededBy && q.id === blockerId) { contact = q; break; }
    }
    if (!contact) contact = contacts.find(q => contactMatchesId(q, blockerId));
    return contact?.kind === "track" && !["own", "friendly", "allied"].includes(contact.affiliation) ? contact : null;
  }
  // Inputs are independently eligible aim/safety solutions in priority order,
  // including those withheld only by visibility. An interposer gets its own
  // solution, never the blocked target's ray, harm estimate or firing debit.
  function laserTargetPolicy(solutions, order = {}, rules = DEFAULTS, receiverId) {
    const byId = new Map(solutions.map(q => [q.contact.id, q]));
    const contacts = solutions.map(q => q.contact);
    const roots = order.mode === "track" ? [...new Map((order.targetIds || [order.targetId])
      .map(id => solutions.find(q => contactMatchesId(q.contact, id, false, receiverId))).filter(Boolean)
      .map(q => [q.contact.id, q])).values()] : solutions;
    const ranks = new Map(roots.map((q, i) => [q.contact.id, i]));
    const engagements = new Map(), allowed = new Set(roots.map(q => q.contact.id));
    let hasInterposition = false;
    for (const root of roots) {
      const visited = new Set([root.contact.id]);
      let candidate = root;
      while (candidate.visibility?.status === "no-solution") {
        const interposer = laserInterposer(candidate.visibility, contacts);
        const next = interposer && byId.get(interposer.id);
        if (!next || visited.has(next.contact.id)) break;
        visited.add(next.contact.id); allowed.add(next.contact.id); hasInterposition = true;
        if ((ranks.get(root.contact.id) ?? Infinity) < (ranks.get(next.contact.id) ?? Infinity) &&
          !engagements.has(next.contact.id)) engagements.set(next.contact.id, {
          reason: "engaged-interposer", targetId: root.contact.id, interposerId: next.contact.id });
        candidate = next;
      }
    }
    const candidates = solutions.filter(q => allowed.has(q.contact.id) && q.visibility?.status !== "no-solution")
      .map(q => engagements.has(q.contact.id) ? { ...q, engagement: engagements.get(q.contact.id) } : q);
    if (order.mode === "track") candidates.sort((a, b) =>
      (ranks.get(a.contact.id) ?? Infinity) - (ranks.get(b.contact.id) ?? Infinity));
    const fallback = candidates.findIndex(q => q.engagement);
    const priorityRestricted = fallback >= 0;
    return { candidates: priorityRestricted ? candidates.slice(0, fallback || 1) : candidates,
      hasInterposition, priorityRestricted };
  }
  function shieldDeflection(dose, capacity, width, covered = true) {
    if (![dose, capacity, width].every(Number.isFinite) || dose < 0 || capacity < 0 || width <= 0 || width > TAU) throw new Error("Invalid shield deflection inputs.");
    const gain = DEFAULTS.shieldWidth / clamp(width, 0.05, TAU);
    const absorbed = covered ? Math.min(dose, capacity * gain) : 0;
    return { absorbed, bankCost: absorbed / gain, gain, excess: dose - absorbed };
  }
  function apparentExtentMeasurement(angularExtent, angularSigma, estimatedRange, rangeSigma, windowWidth) {
    if (![angularExtent, angularSigma, estimatedRange, rangeSigma, windowWidth].every(Number.isFinite) ||
      angularSigma <= 0 || estimatedRange < 0 || rangeSigma < 0 || windowWidth <= 0) throw new Error("Invalid apparent extent measurement.");
    const angle = clamp(angularExtent, 0, Math.PI);
    const resolved = angle > 3 * angularSigma && angle < windowWidth;
    return { angularExtent: angle, angularExtentSigma: angularSigma, extentResolved: resolved,
      observedExtent: resolved ? estimatedRange * Math.sin(angle / 2) : null,
      extentSigma: resolved ? Math.hypot(Math.sin(angle / 2) * rangeSigma,
        estimatedRange * Math.cos(angle / 2) * angularSigma / 2) : null };
  }
  function activeCovariance(receiver, emitter, bearing, delay, c, bearingSigma, delaySigma) {
    const u = [Math.cos(bearing), Math.sin(bearing)], du = [-u[1], u[0]];
    const d = [receiver.x - emitter.x, receiver.y - emitter.y], l = c * delay;
    const denom = 2 * (l + d[0] * u[0] + d[1] * u[1]), numerator = l * l - d[0] ** 2 - d[1] ** 2;
    const range = numerator / denom, rb = -numerator * 2 * (d[0] * du[0] + d[1] * du[1]) / denom ** 2;
    const rt = c * (2 * l * denom - 2 * numerator) / denom ** 2;
    const jb = u.map((v, i) => rb * v + range * du[i]), jt = u.map(v => rt * v);
    return activeAngularCovariance(matrix(2, (i, j) => jb[i] * jb[j] * bearingSigma ** 2 + jt[i] * jt[j] * delaySigma ** 2 + (i === j ? 0.08 ** 2 : 0)), receiver, emitter, bearing, delay, c, bearingSigma);
  }
  const orbitalCurrent = trackScratch(), orbitalPrediction = trackScratch();
  function predictOrbitalIntercept(contact, observer, time, c, mu = 0, accelerationNoise = 0.025, mode = "gravity") {
    if (!contact.covariance) return predictIntercept(contact, observer, time, c);
    const current = propagateTrackInto(contact, time, orbitalCurrent, mu, accelerationNoise, mode);
    let delay = Math.hypot(current.x - observer.x, current.y - observer.y) / c, p = current;
    for (let i = 0; i < 12; i++) {
      p = propagateTrackInto(current, time + delay, orbitalPrediction, mu, accelerationNoise, mode);
      const dx = p.x - observer.x, dy = p.y - observer.y, range = Math.hypot(dx, dy);
      const residual = range - c * delay;
      if (Math.abs(residual) < 1e-8) break;
      const derivative = (dx * p.vx + dy * p.vy) / Math.max(1e-9, range) - c;
      if (derivative >= 0) return null;
      delay = Math.max(0, delay - residual / derivative);
      if (delay > 2000 / c) return null;
    }
    const epoch = time + delay;
    p = propagateTrackInto(current, epoch, orbitalPrediction, mu, accelerationNoise, mode);
    if (Math.abs(Math.hypot(p.x - observer.x, p.y - observer.y) - c * delay) > 1e-5) return null;
    return { x: p.x, y: p.y, delay, range: c * delay, heading: Math.atan2(p.y - observer.y, p.x - observer.x),
      covariance: p.covariance.map(row => row.slice()), positionSigma: p.positionSigma, epoch };
  }
  function earliestLaserReach(contact, observer, time, rules, rangeLimit = 2000, ownSpeedBound = rules.maxSpeed) {
    if (rules.mu !== 0 && rules.trackerMode === "gravity") return time;
    if (![contact.x, contact.y, contact.vx, contact.vy, contact.epoch, observer.x, observer.y,
      observer.vx, observer.vy, rules.maxSpeed, rules.c, rangeLimit, ownSpeedBound].every(Number.isFinite) || !(rules.c > 0)) return time;
    const age = Math.max(0, time - contact.epoch), speed = Math.hypot(contact.vx, contact.vy),
      range = Math.hypot(contact.x + contact.vx * age - observer.x, contact.y + contact.vy * age - observer.y);
    if (!Number.isFinite(range)) return time;
    // A CV estimate can move at its measured speed even above the physical cap.
    // During an admissible flight it travels at most speed * rangeLimit/c.
    const uncertainty = 4 * Math.hypot(contact.positionSigma || 0, (contact.velocitySigma || 0) * age),
      rounding = 1e-5 + 64 * Number.EPSILON * Math.max(range, rangeLimit, Math.abs(contact.x), Math.abs(contact.y),
        Math.abs(observer.x), Math.abs(observer.y), speed * (age + rangeLimit / rules.c)),
      gap = range - rangeLimit - speed * rangeLimit / rules.c - uncertainty - rounding,
      closing = Math.max(ownSpeedBound, rules.maxSpeed, Math.hypot(observer.vx, observer.vy)) +
        Math.max(rules.maxSpeed, speed) + 4 * Math.abs(contact.velocitySigma || 0);
    return gap > 0 && closing > 0 ? time + gap / closing : time;
  }
  function unreachableRange(contact, observer, time, rules) {
    if (!contact.covariance || rules.trackerMode === "legacy")
      return predictIntercept(contact, observer, time, rules.c)?.range;
    // Exact CV mean arithmetic from predictOrbitalIntercept; no unused covariance construction.
    const age = Math.max(0, time - contact.epoch),
      x = contact.x + (age > 1e-9 ? contact.vx * age : 0), y = contact.y + (age > 1e-9 ? contact.vy * age : 0);
    let delay = Math.hypot(x - observer.x, y - observer.y) / rules.c, px = x, py = y;
    for (let i = 0; i < 12; i++) {
      const h = Math.max(0, time + delay - time);
      px = x + (h > 1e-9 ? contact.vx * h : 0); py = y + (h > 1e-9 ? contact.vy * h : 0);
      const dx = px - observer.x, dy = py - observer.y, range = Math.hypot(dx, dy), residual = range - rules.c * delay;
      if (Math.abs(residual) < 1e-8) break;
      const derivative = (dx * contact.vx + dy * contact.vy) / Math.max(1e-9, range) - rules.c;
      if (derivative >= 0) return;
      delay = Math.max(0, delay - residual / derivative);
      if (delay > 2000 / rules.c) return;
    }
    const h = Math.max(0, time + delay - time);
    px = x + (h > 1e-9 ? contact.vx * h : 0); py = y + (h > 1e-9 ? contact.vy * h : 0);
    if (Math.abs(Math.hypot(px - observer.x, py - observer.y) - rules.c * delay) <= 1e-5) return rules.c * delay;
  }
  function laserAimCandidates(shotIndex, cursor = shotIndex) {
    const candidates = Array.from({ length: 4 }, (_, i) => ({ cursor: cursor + i, center: i === 0 && shotIndex % 9 === 0 }));
    if (!candidates[0].center) candidates.push({ cursor: cursor + 4, center: true });
    return candidates;
  }
  function laserEvidenceSolution(contact, observer, time, rules = DEFAULTS, order = {}, shotIndex = 0, actuatorId = observer.id,
    aimIndex = shotIndex, centerAim = shotIndex % 9 === 0) {
    const policy = order.firePolicy || "standard";
    const result = { firePolicy: policy, trackAge: time - contactEvidenceEpoch(contact), evidenceEpoch: contactEvidenceEpoch(contact),
      trackSource: contactSource(contact, observer.id),
      relayLatency: contact.provenance ? (contact.provenance.availableAt ?? contact.deliveredAt) - contact.provenance.sentAt :
        contact._measurement?.sentAt === undefined ? 0 : contact.deliveredAt - contact._measurement.sentAt,
      ...(order.targetId && order.targetId !== contact.id && contactMatchesId(contact, order.targetId) ?
        { targetResolution: { requestedId: order.targetId, contactId: contact.id,
          reason: contact.mergedFrom?.includes(order.targetId) ? "merged-contact" : "contact-alias" } } : {}),
      shotIndex, aimSequenceIndex: aimIndex, aimPattern: policy === "eliminate" ? "covariance-low-discrepancy" : "center",
      aimSample: 0, aimNormalizedRadius: 0, aimOffset: { x: 0, y: 0 } };
    const reject = reason => ({ ...result, eligible: false, reason });
    if (order.maxEvidenceAge != null && result.trackAge > order.maxEvidenceAge)
      return reject("max-evidence-age");
    if ((contact.layer ?? 0) !== (observer.layer ?? 0)) return reject("target-layer");
    if (!["standard", "eliminate"].includes(policy)) return reject("invalid-fire-policy");
    if (contact.kind !== "track" || !Number.isFinite(contact.observations) || contact.observations < 2) return reject("ranged-track-required");
    if (contact.mergedInto) return reject("merged-contact");
    if (policy === "eliminate" && (order.mode !== "track" || !contactMatchesId(contact, order.targetId))) return reject("explicit-target-required");
    if (![contact.x, contact.y, contact.vx, contact.vy, contact.epoch, contact.deliveredAt, time].every(Number.isFinite) ||
      contact.epoch > time || contact.deliveredAt > time ||
      !Number.isFinite(contact.positionSigma) || contact.positionSigma <= 0 ||
      !Number.isFinite(contact.velocitySigma) || contact.velocitySigma < 0) return reject("nonfinite-track");
    if (contact.covariance && (!Array.isArray(contact.covariance) || contact.covariance.length !== 4 ||
      contact.covariance.some(row => !Array.isArray(row) || row.length !== 4 || !row.every(Number.isFinite))))
      return reject("nonfinite-covariance");
    if (policy === "eliminate" && contact.covariance && rules.mu !== 0 && rules.trackerMode === "gravity" &&
      time - contact.epoch > 128) return reject("gravity-projection-budget");
    const current = policy === "eliminate" && contact.covariance ?
      propagateTrack(contact, time, rules.mu, rules.assumedAcceleration, rules.trackerMode) : contact;
    let intercept = rules.trackerMode === "legacy" ? predictIntercept(contact, observer, time, rules.c) :
      predictOrbitalIntercept(current, observer, time, rules.c, rules.mu, rules.assumedAcceleration, rules.trackerMode);
    if (!intercept) {
      const age = time - contact.epoch;
      const range = Math.hypot(contact.x + contact.vx * age - observer.x, contact.y + contact.vy * age - observer.y);
      if (range > 2000) result.reach = { rangeKm: range, limitKm: 2000, shortfallKm: range - 2000 };
      return reject(range > 2000 ? "pulse-reach" : "no-finite-light-intercept");
    }
    let sigma, covariance, offset = result.aimOffset, previousDelay, previousResidual, converged = policy !== "eliminate";
    // Resolve the sampled point at its own light-arrival epoch, not the center's.
    for (let i = 0; i < (policy === "eliminate" ? 8 : 1); i++) {
      const age = time + intercept.delay - contact.epoch;
      sigma = intercept.positionSigma || Math.hypot(contact.positionSigma, contact.velocitySigma * age,
        .5 * rules.assumedAcceleration * age ** 2);
      const predicted = contact.covariance && policy === "eliminate" ?
        propagateTrack(current, time + intercept.delay, rules.mu, rules.assumedAcceleration, rules.trackerMode) : null;
      if (predicted) sigma = predicted.positionSigma;
      covariance = predicted?.covariance || [[sigma ** 2, 0], [0, sigma ** 2]];
      const a = covariance[0][0], b = (covariance[0][1] + covariance[1][0]) / 2, d = covariance[1][1];
      const scale = Math.max(a, d), determinant = (a / scale) * (d / scale) - (b / scale) ** 2;
      if (!(scale > 0) || !Number.isFinite(scale) || !(determinant > 0) || !Number.isFinite(sigma))
        return reject("nonfinite-covariance");
      if (policy === "eliminate") {
        result.aimSample = centerAim ? 0 : aimIndex + 1;
        let hash = 2166136261;
        for (const char of String(actuatorId)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
        const n = aimIndex + 1, fraction = value => value - Math.floor(value);
        const angle = fraction(hash / 4294967296 + n * .6180339887498949) * TAU;
        const radius = centerAim ? 0 : 2.5 * Math.sqrt(fraction(((hash ^ 0x9e3779b9) >>> 0) / 4294967296 + n * .7548776662466927));
        result.aimNormalizedRadius = radius; result.aimAngle = centerAim ? null : angle;
        const u = radius * Math.cos(angle), v = radius * Math.sin(angle);
        const l = Math.sqrt(a), cross = b / l, minor = Math.sqrt(scale * determinant / (a / scale));
        offset = centerAim ? { x: 0, y: 0 } : { x: l * u, y: cross * u + minor * v };
        const center = predicted || { x: contact.x + contact.vx * age, y: contact.y + contact.vy * age, vx: contact.vx, vy: contact.vy };
        const x = center.x + offset.x, y = center.y + offset.y, range = Math.hypot(x - observer.x, y - observer.y);
        const delay = intercept.delay, residual = range - rules.c * delay;
        const derivative = previousDelay !== undefined && Math.abs(delay - previousDelay) > 1e-12 ?
          (residual - previousResidual) / (delay - previousDelay) :
          ((x - observer.x) * center.vx + (y - observer.y) * center.vy) / Math.max(1e-9, range) - rules.c;
        converged = Math.abs(residual) < 1e-7;
        if (!converged && (!(derivative < 0) || !Number.isFinite(derivative))) return reject("no-finite-light-intercept");
        intercept = { x, y, range, delay: converged ? range / rules.c : Math.max(0, delay - residual / derivative),
          heading: Math.atan2(y - observer.y, x - observer.x) };
        previousDelay = delay; previousResidual = residual;
        if (converged) break;
      }
    }
    Object.assign(result, { intercept, predictedSigma: sigma, aimOffset: offset,
      uncertaintyBasis: contact.covariance ? "propagated-covariance" : "isotropic-sigma" });
    if (intercept.range > 2000) result.reach = { rangeKm: intercept.range, limitKm: 2000, shortfallKm: intercept.range - 2000 };
    if (!converged) return reject("sampled-light-intercept-not-converged");
    if (![intercept.x, intercept.y, intercept.range, intercept.delay, sigma].every(Number.isFinite) ||
      intercept.range > 2000 || intercept.delay > 2000 / rules.c) return reject("pulse-reach");
    let probability = -Math.expm1(-(rules.assumedTargetRadius ** 2) / (2 * sigma ** 2));
    if (policy === "eliminate") {
      // A disk subset times its minimum Gaussian density is a conservative,
      // aim-dependent probability bound, not an independent-shot kill estimate.
      const a = covariance[0][0], b = (covariance[0][1] + covariance[1][0]) / 2, d = covariance[1][1], scale = Math.max(a, d);
      const aa = a / scale, bb = b / scale, dd = d / scale, det = aa * dd - bb ** 2;
      const small = scale * 2 * det / (aa + dd + Math.hypot(aa - dd, 2 * bb));
      const radius = Math.min(rules.assumedTargetRadius, Math.sqrt(small));
      const x = offset.x / Math.sqrt(scale), y = offset.y / Math.sqrt(scale);
      const mahal = Math.max(0, (dd * x * x - 2 * bb * x * y + aa * y * y) / det);
      probability = Math.exp(2 * Math.log(radius) - Math.log(2) - Math.log(scale) - .5 * Math.log(det) -
        .5 * (Math.sqrt(mahal) + radius / Math.sqrt(small)) ** 2);
    }
    result.hitProbability = probability;
    result.probabilityBasis = policy === "eliminate" ? "gaussian-disk-lower-bound" : "legacy-worst-axis";
    result.capture = -Math.expm1(-2 * rules.assumedTargetRadius ** 2 /
      beamRadius(intercept.range, rules.beamWaist, rules.beamDivergence) ** 2);
    if (policy === "standard" && result.trackAge > 8) return reject("stale-track");
    if (!(probability > 0) || !Number.isFinite(probability) || !(result.capture > 0)) return reject("no-positive-estimated-harm");
    if (policy === "standard" && probability < rules.hitThreshold) return reject("hit-probability-floor");
    return { ...result, eligible: true, reason: "conditional-evidence-eligible" };
  }
  function activeAngularCurvature(receiver, emitter, bearing, delay, c) {
    const u = [Math.cos(bearing), Math.sin(bearing)], du = [-u[1], u[0]];
    const d = [receiver.x - emitter.x, receiver.y - emitter.y], l = c * delay;
    const along = d[0] * u[0] + d[1] * u[1], across = d[0] * du[0] + d[1] * du[1];
    const denom = 2 * (l + along), range = (l * l - d[0] ** 2 - d[1] ** 2) / denom;
    const rb = -range * 2 * across / denom;
    const rbb = range * (8 * across ** 2 / denom ** 2 + 2 * along / denom);
    return u.map((value, i) => (rbb - range) * value + 2 * rb * du[i]);
  }
  function activeAngularCovariance(covariance, receiver, emitter, bearing, delay, c, bearingSigma) {
    const curvature = activeAngularCurvature(receiver, emitter, bearing, delay, c);
    // At long range, even small angular errors have consequential radial
    // curvature. A tangent-only covariance falsely rejects successive fixes
    // when timing is precise, spawning a new hypothesis on the same ellipse.
    return covariance.map((row, i) => row.map((value, j) =>
      value + curvature[i] * curvature[j] * bearingSigma ** 4 / 2));
  }
  function activePositionMeasurement(receiver, emitter, bearing, delay, receivedAt, c, bearingSigma, delaySigma) {
    const estimate = activeGeometry(receiver, emitter, bearing, delay, receivedAt, c);
    if (!estimate) return null;
    const curvature = activeAngularCurvature(receiver, emitter, bearing, delay, c);
    return { ...estimate, x: estimate.x - curvature[0] * bearingSigma ** 2 / 2,
      y: estimate.y - curvature[1] * bearingSigma ** 2 / 2,
      positionCovariance: activeCovariance(receiver, emitter, bearing, delay, c, bearingSigma, delaySigma) };
  }
    return {
      outsideFriendlyBeamEnvelope, friendlyFireNavigation, withFriendlyFireNavigation,
      friendlyBeamObstructions, friendlyBeamDiagnostic, laserSolutionOcclusion, laserInterposer,
      laserTargetPolicy, beamCaptureFraction, shieldDeflection, apparentExtentMeasurement,
      activeCovariance, activeAngularCurvature, activeAngularCovariance, activePositionMeasurement,
      predictOrbitalIntercept, earliestLaserReach, unreachableRange,
      laserAimCandidates, laserEvidenceSolution,
    };
  }
  return Object.freeze({ create });
});
