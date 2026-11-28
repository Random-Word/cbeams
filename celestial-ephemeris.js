(function (root, factory) {
  "use strict";
  // Catalog scalars are copied once. Cached frames are owned, immutable public
  // geometry; pose/gravity return caller-owned objects, never cache aliases.
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CelestialEphemeris = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const TAU = 2 * Math.PI, NEGATIVE_ZERO = Symbol("negative-zero");
  function invalid(message, code = "INVALID_CATALOG") {
    const error = new RangeError(message);
    error.code = code;
    throw error;
  }
  function createEphemeris(bodies, { maxEpochs = 8 } = {}) {
    if (!Array.isArray(bodies) || !Number.isSafeInteger(maxEpochs) || maxEpochs < 0 || maxEpochs > 256)
      invalid("Expected a body array and maxEpochs in 0..256.");
    const ids = new Map(), rows = bodies.map((body, index) => {
      if (!body || typeof body.id !== "string" || !body.id || ids.has(body.id))
        invalid("Celestial IDs must be unique nonempty strings.");
      ids.set(body.id, index);
      if (!Number.isFinite(body.radius) || body.radius <= 0 || !Number.isFinite(body.mu) || body.mu < 0)
        invalid("Celestial radius and gravitational parameter are invalid.");
      const row = { id: body.id, parentId: body.parentId ?? null, radius: body.radius, mu: body.mu };
      if (row.parentId !== null) {
        if (typeof row.parentId !== "string" || !Number.isFinite(body.period) || body.period <= 0 ||
          !Number.isFinite(body.orbitRadius) || body.orbitRadius < 0 || !Number.isFinite(body.phase) ||
          (body.direction !== 1 && body.direction !== -1))
          invalid("Celestial orbital parameters are invalid.");
        Object.assign(row, { orbitRadius: body.orbitRadius, phase: body.phase, n: TAU / body.period * body.direction });
        if (!Number.isFinite(row.n) || !Number.isFinite(row.orbitRadius * row.n))
          invalid("Celestial orbital frequency or speed is not finite.");
      }
      return row;
    });
    const order = [], visited = new Uint8Array(rows.length);
    function visit(index) {
      if (visited[index] === 1) invalid("Celestial parent cycle.");
      if (visited[index] === 2) return;
      visited[index] = 1;
      const row = rows[index];
      row.parent = -1;
      if (row.parentId !== null) {
        if (!ids.has(row.parentId)) invalid("Unknown celestial parent.");
        row.parent = ids.get(row.parentId);
        visit(row.parent);
      }
      visited[index] = 2;
      order.push(index);
    }
    for (let index = 0; index < rows.length; index++) visit(index);
    rows.forEach(Object.freeze);
    const cache = new Map();
    const counters = { epochComputations: 0, epochCacheHits: 0, epochEvictions: 0, computedBodies: 0, trigEvaluations: 0 };
    function frame(time) {
      if (!Number.isFinite(time)) invalid("Epoch must be finite.", "INVALID_EPOCH");
      const key = Object.is(time, -0) ? NEGATIVE_ZERO : time;
      if (cache.has(key)) {
        const value = cache.get(key);
        cache.delete(key); cache.set(key, value);
        counters.epochCacheHits++;
        return value;
      }
      const result = new Array(rows.length);
      for (const index of order) {
        const row = rows[index];
        let x = 0, y = 0, vx = 0, vy = 0;
        if (row.parent !== -1) {
          const parent = result[row.parent], angle = row.phase + row.n * time;
          if (!Number.isFinite(angle)) invalid("Orbital angle overflow.", "INVALID_EPOCH");
          const cos = Math.cos(angle), sin = Math.sin(angle);
          x = parent.x + row.orbitRadius * cos; y = parent.y + row.orbitRadius * sin;
          vx = parent.vx - row.orbitRadius * row.n * sin; vy = parent.vy + row.orbitRadius * row.n * cos;
          if (![x, y, vx, vy].every(Number.isFinite)) invalid("Celestial pose overflow.", "INVALID_EPOCH");
          counters.trigEvaluations += 2;
        }
        result[index] = Object.freeze({ id: row.id, x, y, vx, vy });
      }
      Object.freeze(result);
      counters.epochComputations++; counters.computedBodies += rows.length;
      if (maxEpochs) {
        cache.set(key, result);
        if (cache.size > maxEpochs) {
          cache.delete(cache.keys().next().value);
          counters.epochEvictions++;
        }
      }
      return result;
    }
    return Object.freeze({
      frameInto(time, result) {
        if (!Number.isFinite(time) || !(result instanceof Float64Array) || result.length < rows.length * 4)
          invalid("Numeric ephemeris needs a finite epoch and caller-owned storage.", "INVALID_EPOCH");
        for (const index of order) {
          const row = rows[index], at = index * 4;
          let x = 0, y = 0, vx = 0, vy = 0;
          if (row.parent !== -1) {
            const parent = row.parent * 4, angle = row.phase + row.n * time;
            const cos = Math.cos(angle), sin = Math.sin(angle);
            x = result[parent] + row.orbitRadius * cos;
            y = result[parent + 1] + row.orbitRadius * sin;
            vx = result[parent + 2] - row.orbitRadius * row.n * sin;
            vy = result[parent + 3] + row.orbitRadius * row.n * cos;
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(vx) || !Number.isFinite(vy))
              invalid("Celestial pose overflow.", "INVALID_EPOCH");
          }
          result[at] = x; result[at + 1] = y; result[at + 2] = vx; result[at + 3] = vy;
        }
        return rows.length;
      },
      pose(id, time) {
        if (!ids.has(id)) invalid("Unknown celestial body.", "UNKNOWN_BODY");
        const p = frame(time)[ids.get(id)];
        return { x: p.x, y: p.y, vx: p.vx, vy: p.vy };
      },
      frame,
      gravity(state, time) {
        if (!state || !Number.isFinite(state.x) || !Number.isFinite(state.y) || !Number.isFinite(time))
          invalid("Gravity requires a finite position and epoch.", "INVALID_STATE");
        if ((state.layer ?? 0) !== 0) return { x: 0, y: 0 };
        const positions = frame(time);
        let x = 0, y = 0;
        for (let index = 0; index < rows.length; index++) {
          const body = rows[index], p = positions[index], dx = p.x - state.x, dy = p.y - state.y;
          const r = Math.max(body.radius, Math.hypot(dx, dy)), factor = body.mu / r ** 3;
          x += dx * factor; y += dy * factor;
        }
        return { x, y };
      },
      stats() { return { ...counters, cacheEntries: cache.size, bodyCount: rows.length }; },
      clearCache() { cache.clear(); },
    });
  }
  return Object.freeze({ createEphemeris });
});
