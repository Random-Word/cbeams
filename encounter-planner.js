(function (root, factory) {
  const node = typeof module === "object" && module.exports;
  const api = factory(node ? require("./module-physics.js") : root.ModulePhysics,
    node ? require("./spectral-law.js") : root.SpectralLaw,
    node ? require("./contact-targeting.js") : root.ContactTargeting,
    node ? require("./play-commands-core.js") : root.CbeamsPlayCommandsCore,
    node ? require("./celestial-ephemeris.js") : root.CelestialEphemeris);
  if (node) module.exports = api;
  else root.CbeamsEncounter = api;
})(typeof globalThis === "object" ? globalThis : this, function (Physics, Spectral, Targeting, Commands, Celestial) {
  "use strict";
  const HZ = 20, CLOCK_EPS = 1e-8, LEDGER_EPS = .00050001;
  const MAX_HORIZON = 86400, MIN_LEG = 1, PASSES = 4;
  const POSITION = .1, VELOCITY = .01;
  const finite = Number.isFinite, pose = p => !!p && [p.x, p.y, p.vx, p.vy].every(finite);
  const layer = row => row.layer ?? 0;
  const validLayer = row => Number.isInteger(layer(row)) && layer(row) >= 0 && layer(row) <= 2;
  const id = value => typeof value === "string" && value.length > 0;
  const grid = value => finite(value) && Number.isSafeInteger(Math.round(value * HZ)) &&
    Math.abs(value * HZ - Math.round(value * HZ)) <= 1e-6;
  const ticks = value => Math.round(value * HZ);
  const atClock = (a, b) => finite(a) && Math.abs(a - b) <= CLOCK_EPS;
  const brightness = (force, drives) => drives * Spectral.LAW.activity.driveWarm * Physics.driveThrottle(force, drives);

  function project(contact, absoluteTime) {
    const epoch = contact?.stateEpoch ?? contact?.epoch;
    if (!pose(contact) || !finite(epoch) || !finite(absoluteTime) || absoluteTime < epoch) return null;
    const dt = absoluteTime - epoch;
    const x = contact.x + contact.vx * dt, y = contact.y + contact.vy * dt;
    const sigma = Commands.strikePositionSigma(contact, absoluteTime);
    return finite(x) && finite(y) ? { x, y, vx: contact.vx, vy: contact.vy, sigma: finite(sigma) ? sigma : null } : null;
  }

  function bodyReference(observation, bodyId) {
    const bodies = observation?.bodies;
    if (!id(bodyId) || !Array.isArray(bodies)) return null;
    const body = bodies.find(b => b?.id === bodyId);
    if (!body?.parentId || !["planet", "moon"].includes(body.kind)) return null;
    let ephemeris;
    try { ephemeris = Celestial.createEphemeris(bodies); }
    catch { return null; }
    return { body, at(absoluteTime) {
      try { return { ...ephemeris.pose(bodyId, absoluteTime), sigma: null }; }
      catch { return null; }
    } };
  }

  function freshTrack(contact, now) {
    const observed = Targeting.evidenceEpoch(contact);
    const delivered = contact.deliveredAt ?? contact.receivedAt ?? observed;
    return contact.kind === "track" && validLayer(contact) && !contact.stale && !contact.suspect &&
      !contact.sweptClear && !contact.mergedInto && !contact.supersededBy && contact.retiredAt == null &&
      finite(observed) && observed <= now && !Targeting.expired(contact, now) &&
      finite(delivered) && delivered <= now && !!project(contact, now);
  }

  const editableHull = ship => ship && ship.alive !== false && ship.editable !== false && pose(ship) &&
    validLayer(ship) && Array.isArray(ship.inventory) && finite(ship.mass) && ship.mass > 0 &&
    ship.inventory.some(m => m?.hp > 0);

  function slot(group, index) {
    const span = (index - (group.shipIds.length - 1) / 2) * group.spacingKm;
    const speed = Math.hypot(group.vx, group.vy), radius = Math.hypot(group.x, group.y);
    const east = speed ? -group.vy / speed : radius ? -group.y / radius : 0;
    const north = speed ? group.vx / speed : radius ? group.x / radius : 1;
    return { x: group.x + span * east, y: group.y + span * north, vx: group.vx, vy: group.vy };
  }

  const rowFor = (shipId, at = null) => ({ shipId, at, x: null, y: null, vx: null, vy: null,
    positionError: null, velocityError: null, peak: null, coast: null, powered: null, deltaV: null, segments: [] });
  const failed = (name, after, issue, rows = []) => ({ name, after, ok: false, flights: new Map(),
    rows, peak: null, coast: null, issue });

  function encounterReference(observation, intent, own) {
    if (intent.bodyId !== undefined) {
      if (intent.contactId !== undefined || intent.ownerId !== undefined)
        return "Choose either a public bodyId or a delivered contactId with optional ownerId, not both.";
      return bodyReference(observation, intent.bodyId) ?? "Select a public planet or moon with a valid orbital ephemeris.";
    }
    if (!Array.isArray(observation.contacts) || !id(intent.contactId) || intent.ownerId !== undefined && !id(intent.ownerId))
      return "Select a delivered contact and, if needed, its picture owner.";
    const owners = new Set([...own.values()].map(ship => ship.contactPictureOwnerId ?? ship.id));
    const contacts = observation.contacts.filter(c => c?.id === intent.contactId &&
      (intent.ownerId === undefined || (c.ownerId ?? c.receiverId) === intent.ownerId));
    const contact = contacts[0], owner = contact?.ownerId ?? contact?.receiverId;
    if (contacts.length !== 1 || !owners.has(owner))
      return contacts.length > 1 ? "This contact ID is ambiguous; select its picture owner." :
        "The contact is not in the selected own contact picture.";
    if (!freshTrack(contact, observation.time)) return "Select a fresh, non-suspect delivered ranged track.";
    return { contact, at: time => project(contact, time) };
  }

  function prepare(observation, intent, forecast) {
    if (!finite(observation?.time) || observation.time < 0 || !Array.isArray(observation.own) || typeof forecast !== "function")
      return "Encounter planning needs a private SYSTEM observation and a flight preview.";
    const limit = Math.min(observation.rules?.maxFlightHorizon ?? MAX_HORIZON, MAX_HORIZON);
    const cap = Math.floor(limit * HZ);
    if (!grid(intent?.after) || ticks(intent.after) < MIN_LEG || ticks(intent.after) > cap || !finite(cap))
      return `Encounter time must be 0.05–${limit} seconds from now in 0.05-second steps.`;
    if (!finite(intent.minCoast) || intent.minCoast < 0 ||
      intent.maxPeak !== undefined && (!finite(intent.maxPeak) || intent.maxPeak < 0) ||
      intent.timeLocked !== undefined && typeof intent.timeLocked !== "boolean")
      return "Minimum coast and optional peak cap must be nonnegative finite numbers; timeLocked must be a boolean.";
    const own = new Map(observation.own.filter(ship => id(ship?.id)).map(ship => [ship.id, ship]));
    const reference = encounterReference(observation, intent, own);
    if (typeof reference === "string") return reference;
    if (!Array.isArray(intent.groups) || !intent.groups.length || intent.groups.length > own.size)
      return "Select at least one own flight group.";
    const after = ticks(intent.after), hulls = [], used = new Set();
    for (const group of intent.groups) {
      if (!pose(group) || !grid(group.offsetSeconds) || !finite(group.spacingKm) || group.spacingKm < 0 ||
        !Array.isArray(group.shipIds) || !group.shipIds.length || group.shipIds.length > own.size)
        return "Each group needs hulls, finite relative position and velocity, nonnegative spacing and a 0.05-second stagger.";
      const offset = ticks(group.offsetSeconds);
      if (after + offset < MIN_LEG || after + offset > cap)
        return `Every staggered encounter must be 0.05–${limit} seconds from now.`;
      for (const [index, shipId] of group.shipIds.entries()) {
        const ship = own.get(shipId);
        if (!id(shipId) || used.has(shipId) || !editableHull(ship))
          return "Every hull must be a distinct editable own hull with live hardware and a known pose.";
        if (reference.contact && layer(ship) !== layer(reference.contact)) return "Every selected hull must be in the contact's layer.";
        const relative = slot(group, index);
        if (!pose(relative)) return "A spaced slot is outside the numeric range.";
        if (reference.body && Math.hypot(relative.x, relative.y) <= reference.body.radius + (ship.radius ?? 0))
          return `${shipId}'s slot intersects the public body's surface. Increase its offset or adjust spacing.`;
        const drives = ship.inventory.filter(m => m?.hp > 0 && m.type === "drive").length;
        const thrust = Physics.driveRatedForce(drives);
        const acceleration = thrust / ship.mass;
        if (!finite(acceleration)) return "The hull's rated acceleration is outside the numeric range.";
        used.add(shipId);
        hulls.push({ ship, relative, offset, drives, acceleration,
          positionTolerance: group.shipIds.length > 1 && group.spacingKm > 0 ? Math.min(POSITION, group.spacingKm / 4) : POSITION });
      }
    }
    const floorCoast = Math.floor(intent.minCoast * HZ);
    const finalCoast = floorCoast + Number(floorCoast / HZ < intent.minCoast);
    return { now: observation.time, reference, hulls, after, cap, finalCoast, minCoast: intent.minCoast, maxPeak: intent.maxPeak,
      timeLocked: intent.timeLocked === true };
  }

  function schedule(hull, target, duration, coast, profile, maxPeak) {
    const active = duration - coast, final = duration / HZ;
    const limit = Math.min(hull.acceleration, maxPeak === undefined || !hull.drives ? Infinity :
      hull.acceleration * (maxPeak / brightness(Physics.driveRatedForce(hull.drives), hull.drives)));
    if (active < MIN_LEG || !limit) return { mode: "sequence", legs: [
      { mode: "coast", duration: final }, { mode: "coast" },
    ] };
    const ship = hull.exit ?? hull.ship;
    const dx = target.x - ship.x - ship.vx * final, dy = target.y - ship.y - ship.vy * final;
    const dvx = target.vx - ship.vx, dvy = target.vy - ship.vy;
    const legs = [];
    const add = (durationTicks, magnitude, x, y) => {
      if (!durationTicks) return;
      const duration = durationTicks / HZ, power = Math.min(limit, magnitude) / hull.acceleration;
      if (power > 0 && finite(power)) legs.push({ mode: "burn", heading: Math.atan2(y, x), power, duration });
      else legs.push({ mode: "coast", duration });
    };
    if (active === MIN_LEG) add(active, Math.hypot(dvx, dvy) * HZ, dvx, dvy);
    else {
      const powered = Math.max(2, Math.min(active, Math.round(profile * active))), gap = active - powered;
      let best;
      for (const split of [.5, .4, .6, .3, .7]) {
        const first = Math.max(MIN_LEG, Math.min(powered - MIN_LEG, Math.round(powered * split)));
        const second = powered - first;
        // Two impulses at the burn midpoints reproduce the two moments of constant thrust.
        const w2 = (coast + second / 2) / HZ, difference = (active - powered / 2) / HZ;
        const ux = (dx - w2 * dvx) / difference, uy = (dy - w2 * dvy) / difference;
        const a = Math.hypot(ux, uy) * HZ / first, b = Math.hypot(dvx - ux, dvy - uy) * HZ / second;
        const score = Math.max(a, b);
        if (!finite(score) || best && score >= best.score) continue;
        best = { first, second, a, b, ux, uy, score };
      }
      if (!best) return null;
      const { first, second, a, b, ux, uy } = best;
      add(first, a, ux, uy);
      add(gap, 0, 0, 0);
      add(second, b, dvx - ux, dvy - uy);
    }
    add(coast, 0, 0, 0);
    // Keep an ordinary sequence at the exact horizon cap despite summed binary durations.
    const last = legs.at(-1), beforeLast = legs.slice(0, -1).reduce((sum, leg) => sum + leg.duration, 0);
    if (beforeLast + last.duration > final && final - beforeLast >= .05) last.duration = final - beforeLast;
    // A leg index change records an exact preview point even at an earlier group's encounter.
    legs.push({ mode: "coast" });
    return { mode: "sequence", legs };
  }

  function activity(path, hull, now, at) {
    const ledger = path.payloadEmissions?.rows;
    if (!Array.isArray(ledger) || !ledger.length) return null;
    const segments = [];
    let covered = now, lastBurn = null, powered = 0, peakForce = 0, afterBurn = false;
    for (const row of ledger) {
      if (!row) return null;
      const start = row.from?.time, end = row.through?.time;
      const { thrustOnSeconds: on, thrustOffSeconds: off, peakForce: force } = row;
      if (![start, end, on, off, force].every(finite) || end < start || on < 0 || off < 0 || force < 0) return null;
      if (start >= at - LEDGER_EPS && end > at + LEDGER_EPS) {
        if (on > 0) afterBurn = true;
        if (Math.abs(covered - at) <= LEDGER_EPS) continue;
      }
      if (end <= now || start >= at) continue;
      if (Math.abs(start - covered) > LEDGER_EPS || Math.abs(on + off - (end - start)) > 3 * LEDGER_EPS ||
        on > 0 && (off > 0 || end > at + LEDGER_EPS || !hull.drives) || on === 0 && force > 0)
        return null;
      const through = end >= at - LEDGER_EPS ? at : end;
      if (through <= covered) continue;
      const warm = brightness(force, hull.drives);
      if (on > 0) {
        powered += on;
        lastBurn = through;
        peakForce = Math.max(peakForce, force);
      }
      segments.push({ from: covered, through, brightness: warm });
      covered = through;
    }
    if (!atClock(covered, at)) return null;
    const actualEnd = path.propulsion?.lastBurnEnd;
    const exactBurnEnd = lastBurn !== null && !afterBurn && finite(actualEnd) && Math.abs(actualEnd - lastBurn) <= LEDGER_EPS;
    const exactForce = path.propulsion?.peakAcceleration * hull.ship.mass;
    const exactPeak = !afterBurn && exactForce >= 0 && Math.abs(exactForce - peakForce) <= LEDGER_EPS
      ? brightness(exactForce, hull.drives) : null;
    const peak = brightness(peakForce, hull.drives);
    const coast = at - (lastBurn === null ? now : exactBurnEnd ? actualEnd : lastBurn);
    const deltaV = !afterBurn && finite(path.propulsion?.deltaV) && path.propulsion.deltaV >= 0 ? path.propulsion.deltaV :
      lastBurn === null ? 0 : null;
    return { segments, powered, coast, deltaV, peak: exactPeak ?? peak,
      // Preview emission rows round to .001; don't pass a hard limit on a rounded edge.
      coastLower: lastBurn === null || exactBurnEnd ? coast : coast - LEDGER_EPS,
      peakUpper: exactPeak ?? (lastBurn === null ? 0 : peak + brightness(LEDGER_EPS, hull.drives)) };
  }

  function gatewayExit(path, ship, legs) {
    const points = path?.points, first = points?.[0];
    if (!Array.isArray(points) || !first || layer(first) !== layer(ship) || !Array.isArray(path.transitions) ||
      !Array.isArray(path.fallbacks) || path.fallbacks.length) return null;
    let previous = first, exit, index = 0;
    for (const point of points) {
      if (!point) return null;
      if (layer(point) !== layer(previous) || point.segment !== previous.segment) {
        const step = path.transitions[index];
        if (step?.index !== index || step.mode !== "translate" || legs[index]?.toLayer !== point.layer ||
          point.segment !== previous.segment + 1 || !atClock(step.time, point.time) ||
          !atClock(previous.time, point.time) || !pose(point)) return null;
        exit = point;
        index++;
      }
      previous = point;
    }
    return index === legs.length && exit?.layer === 0 ? exit : null;
  }

  function review(path, hull, target, now, previewEnd, minCoast, maxPeak) {
    const row = rowFor(hull.ship.id, target.at);
    if (!path) return { ...row, issue: "This hull has no preview path." };
    const issue = path.failure?.message || (path.failure || path.status === "failed" || path.collision ||
      path.impact || path.surfaceAssessment?.status === "impact" || path.fallbacks?.length ?
      "The preview reports a failed flight or a fallback." : null);
    const points = Array.isArray(path.points) ? path.points : [];
    if (points.length) row.path = { id: path.id, points };
    if (issue) return { ...row, issue };
    const first = points[0], last = points.at(-1);
    if (!atClock(first?.time, now) || !finite(previewEnd) || previewEnd < target.at - CLOCK_EPS ||
      !finite(last?.time) || last.time < target.at - CLOCK_EPS)
      return { ...row, issue: "The flight preview ended before the scheduled encounter or used a different start." };
    if (target.body) {
      const surface = path.surfaceAssessment;
      if (surface?.status !== "clear-through-preview" || !atClock(surface.from, now) ||
        !finite(surface.through) || surface.through < target.at - CLOCK_EPS ||
        surface.hazard || path.surfaceClearance?.km <= 0 || !Array.isArray(path.fallbacks))
        return { ...row, issue: "The preview does not verify surface clearance without fallbacks through arrival." };
    }
    if (hull.prefix) {
      const exit = gatewayExit(path, hull.ship, hull.prefix);
      if (!exit || !atClock(exit.time, hull.exit.time))
        return { ...row, issue: "The integrated preview does not verify the scheduled gateway exit." };
    }
    const point = points.find(p => atClock(p?.time, target.at));
    if (!pose(point) || (hull.prefix ? point.layer !== 0 :
      points.some(p => !p || layer(p) !== layer(hull.ship) || (p.segment ?? 0) !== (first.segment ?? 0))))
      return { ...row, issue: "No exact same-layer position and velocity at the scheduled encounter." };
    const x = point.x - target.reference.x, y = point.y - target.reference.y;
    const vx = point.vx - target.reference.vx, vy = point.vy - target.reference.vy;
    const positionError = Math.hypot(x - hull.relative.x, y - hull.relative.y);
    const velocityError = Math.hypot(vx - hull.relative.vx, vy - hull.relative.vy);
    if (![x, y, vx, vy, positionError, velocityError].every(finite))
      return { ...row, issue: "The preview encounter coordinates were not finite." };
    const measured = activity(path, hull, now, target.at);
    Object.assign(row, { x, y, vx, vy, positionError, velocityError, trackSigma: target.reference.sigma });
    if (!measured) return { ...row, issue: "The preview did not account for drive activity through the scheduled encounter." };
    const { coastLower, peakUpper, ...metrics } = measured;
    Object.assign(row, metrics);
    if (coastLower < minCoast - CLOCK_EPS) row.issue = "The preview does not verify the minimum final coast.";
    else if (maxPeak !== undefined && peakUpper > maxPeak + 1e-10) row.issue = "The preview does not verify the peak drive cap.";
    else if (positionError > hull.positionTolerance || velocityError > VELOCITY)
      row.issue = "The preview misses the requested relative position or velocity.";
    return row;
  }

  function requestPreview(forecast, flights, horizon, signal) {
    if (!signal) return forecast(flights, horizon, signal);
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return forecast(flights, horizon, signal);
      }).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }

  async function previewPaths(forecast, flights, horizon, signal) {
    try {
      const preview = await requestPreview(forecast, flights, horizon, signal);
      signal?.throwIfAborted();
      const paths = new Map();
      if (Array.isArray(preview?.paths)) for (const path of preview.paths)
        if (path) paths.set(path.id, paths.has(path.id) ? null : path);
      return { paths, end: preview?.end };
    } catch (error) {
      signal?.throwIfAborted();
      if (error?.name === "AbortError") throw error;
      const detail = error?.issues?.[0]?.message ?? error?.message;
      return { issue: typeof detail === "string" ?
        `Flight preview rejected: ${detail.slice(0, 180)}` : "Flight preview rejected the proposed orders." };
    }
  }

  async function departures(context, observation, base, forecast, signal) {
    const { reference, now, cap } = context;
    const hulls = context.hulls.map(hull => ({ ...hull }));
    const targets = hulls.map(({ offset, relative }) => {
      const duration = base + offset, at = now + duration / HZ, p = reference.at(at);
      return { duration, at, reference: p, body: reference.body, x: p?.x + relative.x, y: p?.y + relative.y,
        vx: p?.vx + relative.vx, vy: p?.vy + relative.vy };
    });
    if (targets.some(target => !pose(target))) return { issue: "The projected encounter coordinates are outside the numeric range." };
    const horizon = Math.max(...targets.map(target => target.duration)) / HZ;
    const flights = new Map();
    for (const [i, { ship }] of hulls.entries()) {
      if (!reference.body || !layer(ship)) continue;
      const { x, y } = targets[i];
      try {
        const transitTimeout = Math.min(horizon, Math.floor(cap / layer(ship)) / HZ);
        const flight = Commands.ftlTransit({ point: { x, y }, toLayer: 0, finalLeg: "coast", transitTimeout },
          { shipId: ship.id, own: [ship], rules: observation.rules, gateways: observation.gateways });
        flights.set(ship.id, flight);
      } catch (error) {
        return { issue: `${ship.id}: ${error.issues?.[0]?.message ?? "No public gateway route to layer 0."}` };
      }
    }
    if (flights.size) {
      const preview = await previewPaths(forecast, flights, horizon, signal);
      if (preview.issue) return preview;
      for (const [i, hull] of hulls.entries()) {
        const { ship } = hull, flight = flights.get(ship.id);
        if (!flight) continue;
        const path = preview.paths.get(ship.id), legs = flight.legs.slice(0, -1);
        // The coast after the last translation is only a probe. Verify the entire
        // replacement sequence, including any later surface crossings, in review.
        const exit = gatewayExit(path, ship, legs);
        if (!exit || !atClock(path.points[0].time, now) || !finite(preview.end) || exit.time > preview.end + CLOCK_EPS)
          return { issue: `${ship.id}: no verified gateway exit to layer 0. Try a later encounter.` };
        const remaining = Math.floor((targets[i].at - exit.time + CLOCK_EPS) * HZ);
        if (remaining < MIN_LEG) return { issue: `${ship.id}: allow more time after gateway transit.` };
        targets[i].duration = remaining;
        hull.exit = exit;
        // A timeout at the crossing itself expires before translation. Keep
        // headroom without reserving the entire probe timeout per leg.
        hull.prefix = legs.map((leg, index) => {
          const start = index ? path.transitions[index - 1].time : now;
          const elapsed = path.transitions[index].time - start;
          return { ...leg, timeout: Math.ceil((elapsed + 1) * HZ) / HZ };
        });
      }
    }
    return { ...context, hulls, targets, horizon, after: base };
  }

  const sameFlight = (a, b) => a.legs.length === b.legs.length && a.legs.every((leg, i) => {
    const other = b.legs[i];
    return leg.mode === other.mode && leg.duration === other.duration && leg.heading === other.heading && leg.power === other.power;
  });

  async function attempt(context, name, coast, profile, forecast, signal) {
    const { hulls, targets, now, maxPeak, horizon } = context;
    const after = context.after / HZ;
    const aim = targets.map(target => ({ ...target }));
    const notVerified = issue => failed(name, after, issue,
      hulls.map((hull, i) => ({ ...rowFor(hull.ship.id, targets[i].at), issue })));
    let best, bestCount = -1, bestMiss = Infinity, prior;
    for (let pass = 0; pass < PASSES; pass++) {
      signal?.throwIfAborted();
      const flights = new Map(hulls.map((hull, i) => {
        const flight = schedule(hull, aim[i], targets[i].duration, coast, profile, maxPeak);
        if (flight && hull.prefix) flight.legs.unshift(...hull.prefix);
        return [hull.ship.id, flight];
      }));
      if ([...flights.values()].includes(null))
        return best ?? notVerified("The proposed flight is outside the numeric range.");
      if (prior && hulls.every(({ ship }) => sameFlight(flights.get(ship.id), prior.get(ship.id)))) break;
      prior = flights;
      const preview = await previewPaths(forecast, flights, horizon, signal);
      if (preview.issue) return best ?? notVerified(preview.issue);
      const rows = hulls.map((hull, i) => review(preview.paths.get(hull.ship.id), hull, targets[i], now, preview.end,
        Math.max(coast / HZ, context.minCoast), maxPeak));
      const verified = rows.filter(row => !row.issue).length, ok = verified === rows.length;
      const result = { name, after, ok, flights: ok ? flights : new Map(), rows,
        peak: rows.every(row => row.peak !== null) ? Math.max(...rows.map(row => row.peak)) : null,
        coast: rows.every(row => row.coast !== null) ? Math.min(...rows.map(row => row.coast)) : null,
        ...(!ok && { issue: rows.find(row => row.issue).issue }) };
      if (ok) return result;
      const miss = rows.reduce((sum, row, i) => sum +
        (row.positionError ?? Infinity) / hulls[i].positionTolerance + (row.velocityError ?? Infinity) / VELOCITY, 0);
      if (verified > bestCount || verified === bestCount && miss < bestMiss) {
        best = result;
        bestMiss = miss;
        bestCount = verified;
      }
      let correction = false;
      for (const [i, row] of rows.entries()) {
        if (!row.issue || row.x === null || row.coast === null || !hulls[i].drives) continue;
        const wanted = hulls[i].relative;
        aim[i].x += wanted.x - row.x;
        aim[i].y += wanted.y - row.y;
        aim[i].vx += wanted.vx - row.vx;
        aim[i].vy += wanted.vy - row.vy;
        correction = true;
      }
      if (!correction) break;
    }
    return best ?? notVerified("No flight preview verified the requested encounter.");
  }

  async function solve({ observation, intent, forecast, signal } = {}) {
    signal?.throwIfAborted();
    const context = prepare(observation, intent, forecast);
    if (typeof context === "string")
      return { options: [failed("Requested", finite(intent?.after) ? intent.after : null, context)] };
    const { after, finalCoast, hulls, cap, maxPeak } = context;
    const shortest = Math.min(...hulls.map(hull => after + hull.offset));
    const longest = Math.max(...hulls.map(hull => after + hull.offset));
    const plan = await departures(context, observation, after, forecast, signal);
    const run = (name, plan, coast, profile) => attempt(plan, name, coast, profile, forecast, signal);
    const requested = plan.issue ? failed("Requested", after / HZ, plan.issue) :
      await run("Requested", plan, finalCoast, maxPeak === undefined ? .65 : 1);
    const options = [requested];
    const available = plan.issue ? 0 : Math.min(...plan.targets.map(target => target.duration));
    if (maxPeak === undefined && available - finalCoast >= 4) {
      const lower = await run("Lower peak", plan, finalCoast, 1);
      if (!requested.ok || lower.ok && lower.peak < requested.peak - 1e-8) options.push(lower);
    }
    const extra = Math.max(1, Math.round((available - finalCoast) / 4));
    if (finalCoast + extra < available) {
      const longer = await run("Longer coast", plan, finalCoast + extra, 1);
      if (!requested.ok || longer.ok && longer.coast > requested.coast + CLOCK_EPS) options.push(longer);
    }
    if (!context.timeLocked) {
      const delay = Math.min(cap - Math.max(after, longest), Math.max(Math.ceil(shortest / 2), finalCoast - shortest + 2, HZ));
      if (delay > 0) {
        const later = await departures(context, observation, after + delay, forecast, signal);
        options.push(later.issue ? failed("Later", (after + delay) / HZ, later.issue) :
          await run("Later", later, finalCoast, 1));
      }
    }
    return { options };
  }

  return { solve, project, slot, freshTrack, editableHull, bodyReference };
});
