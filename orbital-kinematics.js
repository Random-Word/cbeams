/*
 * Shared pure orbital kinematics and swept-circle intersection primitives.
 * Leaf module with zero internal dependencies, usable in both Node and browser.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsOrbitalKinematics = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const DEFAULT_MU = 900;
  const ZERO_FORCE = Object.freeze({ x: 0, y: 0 });

  function gravityAcceleration(x, y, mu = DEFAULT_MU) {
    const r = Math.hypot(x, y);
    if (r < 1e-9) return { x: 0, y: 0 };
    const k = -mu / (r * r * r);
    return { x: k * x, y: k * y };
  }

  function limitSpeed(state, maxSpeed) {
    let speed = Math.hypot(state.vx, state.vy);
    if (speed > maxSpeed) {
      const scale = maxSpeed / speed;
      state.vx *= scale; state.vy *= scale;
      // Component rounding can leave the norm one ULP above the strict limit.
      while ((speed = Math.hypot(state.vx, state.vy)) > maxSpeed) {
        const inward = Math.min(maxSpeed / speed, 1 - Number.EPSILON);
        state.vx *= inward; state.vy *= inward;
      }
    }
    return state;
  }

  function integrateStep(state, dt, mu = DEFAULT_MU, force = ZERO_FORCE, mass = state.mass ?? 1, maxSpeed = Infinity) {
    const f = s => {
      const a = gravityAcceleration(s[0], s[1], mu), speed = Math.hypot(s[2], s[3]), scale = speed > maxSpeed ? maxSpeed / speed : 1;
      return [s[2] * scale, s[3] * scale, a.x + (mass > 0 ? force.x / mass : 0), a.y + (mass > 0 ? force.y / mass : 0)];
    };
    const z = [state.x, state.y, state.vx, state.vy], a = f(z);
    const b = f([z[0] + a[0] * dt / 2, z[1] + a[1] * dt / 2, z[2] + a[2] * dt / 2, z[3] + a[3] * dt / 2]);
    const d = f([z[0] + b[0] * dt / 2, z[1] + b[1] * dt / 2, z[2] + b[2] * dt / 2, z[3] + b[3] * dt / 2]);
    const e = f([z[0] + d[0] * dt, z[1] + d[1] * dt, z[2] + d[2] * dt, z[3] + d[3] * dt]);
    return limitSpeed({ ...state,
      x: z[0] + dt * (a[0] + 2 * b[0] + 2 * d[0] + e[0]) / 6,
      y: z[1] + dt * (a[1] + 2 * b[1] + 2 * d[1] + e[1]) / 6,
      vx: z[2] + dt * (a[2] + 2 * b[2] + 2 * d[2] + e[2]) / 6,
      vy: z[3] + dt * (a[3] + 2 * b[3] + 2 * d[3] + e[3]) / 6 }, maxSpeed);
  }

  function sweptCircle(a0, a1, b0, b1, radius) {
    const x = a0.x - b0.x, y = a0.y - b0.y;
    const dx = a1.x - a0.x - (b1.x - b0.x), dy = a1.y - a0.y - (b1.y - b0.y);
    const aa = dx * dx + dy * dy, bb = 2 * (x * dx + y * dy), cc = x * x + y * y - radius * radius;
    if (cc <= 0) return 0;
    if (aa < 1e-20) return null;
    const disc = bb * bb - 4 * aa * cc;
    if (disc < 0) return null;
    const t = (-bb - Math.sqrt(disc)) / (2 * aa);
    return t >= 0 && t <= 1 ? t : null;
  }

  function coast(physics, state, time, dt, maxSpeed) {
    const derivative = (s, at) => {
      const g = physics.gravity(s, at);
      return { x: s.vx, y: s.vy, vx: g.x, vy: g.y };
    };
    const add = (s, d, h) => Object.fromEntries(["x", "y", "vx", "vy"].map(k => [k, s[k] + h * d[k]]));
    const a = derivative(state, time), b = derivative(add(state, a, dt / 2), time + dt / 2),
      c = derivative(add(state, b, dt / 2), time + dt / 2), d = derivative(add(state, c, dt), time + dt);
    const next = Object.fromEntries(["x", "y", "vx", "vy"].map(k =>
      [k, state[k] + dt / 6 * (a[k] + 2 * b[k] + 2 * c[k] + d[k])]));
    const speed = Math.hypot(next.vx, next.vy);
    if (speed > maxSpeed) { next.vx *= maxSpeed / speed; next.vy *= maxSpeed / speed; }
    return next;
  }

  // Null means the coast could not be resolved, not that it reaches the edge.
  function outboundCoast(bodies, physics, state, at, edge, maxSpeed = 600, maxSteps = 65536) {
    if ((state.layer ?? 0) !== 0 || ![state.x, state.y, state.vx, state.vy, at, edge].every(Number.isFinite) ||
        state.x * state.vx + state.y * state.vy <= 0) return false;
    const radius = state.radius || 0;
    const unbound = (p, time) => {
      let potential = 0;
      for (const body of bodies) {
        const q = physics.pose(body.id, time);
        const distance = Math.hypot(p.x - q.x, p.y - q.y);
        if (distance <= body.radius + radius) return false;
        potential += body.mu / distance;
      }
      return p.x * p.vx + p.y * p.vy > 0 && (p.vx ** 2 + p.vy ** 2) / 2 >= potential;
    };
    if (!unbound(state, at)) return false;
    let pose = state, time = at;
    for (let step = 0; step < maxSteps; step++) {
      if (Math.hypot(pose.x, pose.y) >= edge) return true;
      let dt = Math.min(60, Math.max(.001, (edge - Math.hypot(pose.x, pose.y)) /
        Math.max(.001, Math.hypot(pose.vx, pose.vy))));
      for (const body of bodies) {
        const q = physics.pose(body.id, time), distance = Math.hypot(pose.x - q.x, pose.y - q.y);
        const speed = Math.hypot(pose.vx - q.vx, pose.vy - q.vy);
        dt = Math.min(dt, .05 * distance / Math.max(.001, speed),
          body.mu > 0 ? .05 * Math.sqrt(distance ** 3 / body.mu) : Infinity);
      }
      if (!(dt > 0) || time + dt === time) return null;
      let next;
      for (;;) {
        const full = coast(physics, pose, time, dt, maxSpeed), middle = coast(physics, pose, time, dt / 2, maxSpeed);
        next = coast(physics, middle, time + dt / 2, dt / 2, maxSpeed);
        if (Math.hypot(next.x - full.x, next.y - full.y) <= .001 || dt <= .00001) break;
        dt /= 2;
      }
      for (const body of bodies) {
        const before = physics.pose(body.id, time), after = physics.pose(body.id, time + dt), surface = body.radius + radius;
        if (sweptCircle(pose, next, before, after, Math.max(0, surface - .001)) !== null) return false;
        if (sweptCircle(pose, next, before, after, surface + .001) !== null) return null;
      }
      pose = next; time += dt;
      // Moving bodies do not conserve a global two-body energy.
      if (!unbound(pose, time)) return null;
    }
    return null;
  }

  return { DEFAULT_MU, gravityAcceleration, limitSpeed, integrateStep, sweptCircle, outboundCoast };
});
