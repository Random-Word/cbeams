(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ModulePhysics = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const TAU = 2 * Math.PI, wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const MAX_ARC_INPUT = TAU + .01;
  function normalizeArcWidth(width) {
    return Number.isFinite(width) && width > TAU && width <= MAX_ARC_INPUT ? TAU : width;
  }
  function normalizeArcSettings(settings) {
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) return settings;
    let result = settings;
    const width = normalizeArcWidth(settings.width), focusWidth = normalizeArcWidth(settings.focusWidth);
    if (width < settings.width) result = { ...result, width };
    if (focusWidth < settings.focusWidth) {
      if (result === settings) result = { ...settings };
      result.focusWidth = focusWidth;
    }
    const groups = settings.groups;
    if (Array.isArray(groups)) for (let i = 0; i < groups.length; i++) {
      const group = normalizeArcSettings(groups[i]);
      if (group !== groups[i]) {
        if (result === settings) result = { ...settings };
        if (result.groups === groups) result.groups = groups.slice();
        result.groups[i] = group;
      }
    }
    return result;
  }
  // Ordinary drive plumes are continuous signature, not transients:
  // each live drive adds warmSignature x throttle, where throttle
  // is actual force over rated force (driveThrottle), so partial thrust is
  // dimmer and full emergency power is 1.5x brighter. Coincident sources still
  // combine before receiver-local association.
  const BREACH_SPOOL_SECONDS = 10;
  const EMISSIONS = Object.freeze({ laserStrength: .15, laserDuration: 1, warheadStrength: 60, warheadDuration: 1, breachStrength: 15 });
  function emission(kind, source, time, moduleIds = []) {
    const laser = kind === "laser";
    return { id: `${kind}:${time}:${moduleIds.slice().sort().join(",")}`, kind, time, end: time + (laser ? EMISSIONS.laserDuration : EMISSIONS.warheadDuration),
      strength: (laser ? EMISSIONS.laserStrength : EMISSIONS.warheadStrength) * Math.max(laser ? 0 : 1, moduleIds.length),
      ...(source.side !== undefined ? { side: source.side } : {}), ...(source.team !== undefined ? { team: source.team } : {}),
      ...(source.id !== undefined ? { groupId: source.id } : {}),
      layer: source.layer ?? 0, x: source.x, y: source.y, vx: laser ? source.vx : 0, vy: laser ? source.vy : 0,
      moduleIds: [...moduleIds] };
  }
  function recordBreachEmission(events, source, before, start, end, spool, scales, origin = 0) {
    if (end <= start) return;
    start -= origin; end -= origin;
    const curved = spool.fromLayer === 0;
    for (let i = 0; i < 2; i++) {
      const layer = i ? spool.toLayer : spool.fromLayer, scale = scales[layer] / scales[spool.fromLayer];
      let event;
      for (let j = events.length - 1; j >= 0; j--) {
        const e = events[j];
        if (e.kind === "breach-spool" && e.groupId === source.id && e.layer === layer &&
            Math.abs(e.end - start) < 1e-9 && e.time >= spool.startedAt - origin) { event = e; break; }
      }
      if (!event) {
        event = { id: `breach:${source.id}:${start}:${layer}`, kind: "breach-spool", groupId: source.id,
          time: start, end: start, layer, side: source.side ?? (source.team === "friendly" ? "a" : "b"),
          team: source.team ?? (source.side === "a" ? "friendly" : "enemy"), strength: EMISSIONS.breachStrength,
          x: before.x * scale, y: before.y * scale, vx: (source.x - before.x) * scale / (end - start),
          vy: (source.y - before.y) * scale / (end - start), moduleIds: [] };
        if (curved) event.path = [0, event.x, event.y];
        events.push(event);
      }
      event.end = end;
      if (event.path) event.path.push(end - event.time, source.x * scale, source.y * scale);
    }
  }
  const emissionHistories = new WeakMap();
  function emissionHistory(event) {
    const cached = event.path && emissionHistories.get(event);
    if (cached?.end === event.end) return cached.history;
    const duration = event.end - event.time, path = event.path ||
      [0, event.x, event.y, duration, event.x + event.vx * duration, event.y + event.vy * duration];
    const history = [];
    for (let i = 0; i < path.length; i += 3) history.push({
      time: event.time + path[i], layer: event.layer, alive: true, x: path[i + 1], y: path[i + 2],
      vx: event.vx, vy: event.vy, signature: event.strength, transient: true, emissionKind: event.kind, groupId: event.groupId,
      sensors: [], effects: [], deceptionGroups: [] });
    if (event.path) emissionHistories.set(event, { end: event.end, history });
    return history;
  }
  // Arrival intervals are clipped to actual receiver trajectory segments.
  // Integrators can split these at aperture/duty boundaries without changing
  // the simulation cadence or treating an instantaneous sample as exposure.
  function emissionExposure(event, history, from, to, c, sample, signalPropagation) {
    const windows = [];
    for (let i = 1; i < history.length; i++) {
      const a = history[i - 1], b = history[i];
      if ((a.layer ?? 0) !== event.layer || (b.layer ?? 0) !== event.layer || (a.segment ?? 0) !== (b.segment ?? 0)) continue;
      const lo = Math.max(a.time, from), hi = Math.min(b.time, to);
      if (hi <= lo + 1e-9) continue;
      const arrival = epoch => {
        if (signalPropagation === "instant-v1") return Math.max(lo, Math.min(hi, epoch));
        const point = event.path ? sample(emissionHistory(event), epoch) :
          { x: event.x + event.vx * (epoch - event.time), y: event.y + event.vy * (epoch - event.time) };
        const residual = t => { const p = sample([a, b], t); return t - epoch - Math.hypot(p.x - point.x, p.y - point.y) / c; };
        if (residual(lo) >= 0) return lo;
        if (residual(hi) <= 0) return hi;
        let left = lo, right = hi;
        for (let j = 0; j < 40; j++) { const mid = (left + right) / 2; if (residual(mid) < 0) left = mid; else right = mid; }
        return (left + right) / 2;
      };
      const start = arrival(event.time), end = arrival(event.end);
      if (end > start + 1e-9) windows.push({ start, end });
    }
    return windows;
  }
  function retainEmissions(events, receivers, time, c, scaleExpansion = 1) {
    const radius = receivers.reduce((n, p) => Math.max(n, Math.hypot(p.x, p.y) * scaleExpansion), 0);
    return events.filter(e => {
      let sourceRadius = Math.hypot(e.x, e.y);
      if (e.path) for (let i = 3; i < e.path.length; i += 3)
        sourceRadius = Math.max(sourceRadius, Math.hypot(e.path[i + 1], e.path[i + 2]));
      else sourceRadius += Math.hypot(e.vx, e.vy) * (e.end - e.time);
      return time - e.end <= (sourceRadius + radius) / c + 2;
    });
  }
  function allocate(inventory, mass = 0, signature = .3, radius = 1.2) {
    if (!inventory.length) throw new Error("A physical grouping needs module inventory.");
    for (const m of inventory) {
      m.structureMass ??= mass / inventory.length;
      m.coldSignature ??= signature / inventory.length;
      m.crossSection ??= radius * radius / inventory.length;
    }
  }
  function mass(inventory) {
    let total = 0;
    for (let i = 0; i < inventory.length; i++) {
      const m = inventory[i];
      if (m.hp > 0) total = total + m.mass + (m.structureMass || 0);
    }
    return total;
  }
  const structureMass = inventory => inventory.reduce((n, m) => m.hp > 0 ? n + (m.structureMass || 0) : n, 0);
  const signature = inventory => inventory.reduce((n, m) => m.hp > 0 ? n + (m.coldSignature || 0) : n, 0);
  const radius = inventory => Math.sqrt(inventory.reduce((n, m) => m.hp > 0 ? n + (m.crossSection || 0) : n, 0));
  const moduleLayouts = new WeakMap();
  const layoutPriority = { drive: 0, shield: 1, laser: 1, sensor: 1, hull: 3, "quantum-endpoint": 3 };
  function packModuleLayout(inventory) {
    let rings = 0;
    while (1 + 3 * rings * (rings + 1) < inventory.length) rings++;
    const r = 1 / (2 * rings + 1), slots = [];
    for (let q = -rings; q <= rings; q++) for (let s = -rings; s <= rings; s++) {
      if (Math.abs(q + s) <= rings) slots.push({ x: (2 * q + s) * r, y: Math.sqrt(3) * s * r });
    }
    const rows = inventory.map(m => {
      const { x, y } = m.layout || {};
      return { m, x, y, explicit: Number.isFinite(x) && Number.isFinite(y), slot: -1 };
    }).sort((a, b) => Number(b.explicit) - Number(a.explicit) ||
      (layoutPriority[a.m.type] ?? 2) - (layoutPriority[b.m.type] ?? 2) ||
      (a.m.id < b.m.id ? -1 : a.m.id > b.m.id ? 1 : 0));
    let flank = 1;
    for (const row of rows) {
      const type = row.m.type;
      const x = row.explicit ? row.x : type === "drive" ? -1 : type === "laser" || type === "shield" ? 1 : type === "sensor" ? .5 : 0;
      const y = row.explicit ? row.y : type === "sensor" ? .8 * (flank *= -1) : 0;
      let best = Infinity;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (slot.used) continue;
        const distance = Math.hypot(slot.x - x, slot.y - y);
        if (row.slot === -1 || distance < best) { row.slot = i; best = distance; }
      }
      slots[row.slot].used = true;
    }
    for (const row of rows) if (row.explicit) {
      const length = Math.hypot(row.x, row.y), scale = length > 1 - r ? (1 - r) / length : 1;
      const x = row.x * scale, y = row.y * scale;
      if (!slots.some((slot, i) => slot.used && i !== row.slot && Math.hypot(slot.x - x, slot.y - y) < 2 * r - 1e-12))
        Object.assign(slots[row.slot], { x, y });
    }
    const modules = [], centers = new Float64Array(2 * rows.length);
    for (let i = 0; i < rows.length; i++) {
      const { m, slot } = rows[i];
      modules.push(m);
      centers[2 * i] = slots[slot].x;
      centers[2 * i + 1] = slots[slot].y;
    }
    return { modules, centers, r, radius: -1 };
  }
  function layoutModules(inventory, hullRadius) {
    let layout = moduleLayouts.get(inventory);
    if (!layout || layout.modules.length !== inventory.length) {
      layout = packModuleLayout(inventory);
      moduleLayouts.set(inventory, layout);
    }
    if (layout.radius === hullRadius) return;
    layout.radius = hullRadius;
    // Derived hit geometry is local to the physical owner. Checkpoints and
    // snapshots keep module identity and placement, not these cached values.
    for (let i = 0; i < layout.modules.length; i++) {
      const m = layout.modules[i];
      if (!Object.hasOwn(m, "lx")) Object.defineProperties(m, {
        lx: { writable: true }, ly: { writable: true }, lr: { writable: true },
      });
      m.lx = layout.centers[2 * i] * hullRadius;
      m.ly = layout.centers[2 * i + 1] * hullRadius;
      m.lr = layout.r * hullRadius;
    }
  }
  function distributeBank(inventory, type, total, field) {
    const hardware = inventory.filter(m => m.type === type);
    const previous = hardware.reduce((n, m) => n + (m[field] || 0), 0);
    for (const m of hardware) m[field] = previous > 0 ? total * (m[field] || 0) / previous : total / hardware.length;
  }
  function bank(inventory, type, field) {
    return inventory.filter(m => m.type === type).reduce((n, m) => n + (m[field] || 0), 0);
  }
  // linkage "single" (rules v20 passive pictures): a chain of emitters each within
  // resolution of its neighbour is one smear; boundaries exist only at gaps wider
  // than the resolution, so they cannot move with sort order. Delay is ignored.
  function resolveReturns(input, angularResolution, delayResolution = Infinity, { linkage = "complete" } = {}) {
    if (!(angularResolution > 0) || !(delayResolution >= 0)) throw new Error("Angular resolution must be positive; delay resolution must be nonnegative.");
    const sorted = input.filter(r => r.power > 0 && Number.isFinite(r.bearing)).map(r => ({ ...r, bearing: wrap(r.bearing) }))
      .sort((a, b) => a.bearing - b.bearing);
    if (!sorted.length) return [];
    let start = 0, largest = -1;
    for (let i = 0; i < sorted.length; i++) {
      const gap = (sorted[(i + 1) % sorted.length].bearing - sorted[i].bearing + TAU) % TAU;
      if (gap > largest) { largest = gap; start = (i + 1) % sorted.length; }
    }
    const groups = [];
    if (linkage === "single") {
      for (let i = 0; i < sorted.length; i++) {
        const ray = sorted[(start + i) % sorted.length], last = groups.at(-1)?.at(-1);
        if (last && (ray.bearing - last.bearing + TAU) % TAU <= angularResolution) groups.at(-1).push(ray);
        else groups.push([ray]);
      }
    } else for (let i = 0; i < sorted.length; i++) {
      const ray = sorted[(start + i) % sorted.length];
      const group = groups.find(g => Math.abs(wrap(ray.bearing - g[0].bearing)) <= angularResolution &&
        g.every(q => Math.abs(wrap(ray.bearing - q.bearing)) <= angularResolution &&
          (ray.delay === undefined || q.delay === undefined || Math.abs(ray.delay - q.delay) <= delayResolution)));
      if (group) group.push(ray); else groups.push([ray]);
    }
    return groups.map(rays => {
      const power = rays.reduce((n, r) => n + r.power, 0);
      const mean = key => rays.reduce((n, r) => n + r.power * (r[key] || 0), 0) / power;
      const bearing = Math.atan2(mean("sin"), mean("cos"));
      const angle = Number.isFinite(bearing) && rays.some(r => r.sin !== undefined) ? bearing :
        Math.atan2(rays.reduce((n, r) => n + r.power * Math.sin(r.bearing), 0),
          rays.reduce((n, r) => n + r.power * Math.cos(r.bearing), 0));
      const result = { power, bearing: angle, epoch: mean("epoch"), delay: rays.every(r => r.delay !== undefined) ? mean("delay") : undefined,
        angularSpread: Math.sqrt(rays.reduce((n, r) => n + r.power * wrap(r.bearing - angle) ** 2, 0) / power),
        rays };
      // Rules v18 spectral rays: an unresolved pool carries the SUM of its
      // members' band vectors (SpectralLaw.accumulate), never member identity.
      if (rays.some(r => r.band !== undefined)) {
        const bands = result.bands = new Float64Array(8);
        for (const r of rays) {
          if (r.band === undefined) continue;
          bands[r.band] += r.bandPower;
          if (r.extra) for (let b = 0; b < 8; b++) bands[b] += r.extra[b] * r.extraScale;
        }
      }
      return result;
    });
  }
  // Numerical module rays are invocation scratch. Only pooled return records
  // escape; no module-sized ray object graph is constructed or cloned.
  function createRayScratch(capacity = 64) {
    const names = ["power", "bearing", "epoch", "delay", "range", "echo", "jamShare", "activeShare", "radius", "transient",
      "band", "bandPower", "extraScale"];
    const scratch = { length: 0, capacity, transmit: [], extra: [], order: [] };
    for (const name of names) scratch[name] = new Float64Array(capacity);
    scratch.clear = () => {
      scratch.transmit.length = scratch.extra.length = scratch.order.length = 0;
      scratch.length = 0;
    };
    scratch.add = (power, bearing, epoch, delay, range, echo, jamShare, radius, transient, transmit,
      band = -1, bandPower = 0, extra = null, extraScale = 0, activeShare = 0) => {
      if (scratch.length === scratch.capacity) {
        scratch.capacity *= 2;
        for (const name of names) {
          const grown = new Float64Array(scratch.capacity);
          grown.set(scratch[name]); scratch[name] = grown;
        }
      }
      const i = scratch.length++;
      scratch.power[i] = power; scratch.bearing[i] = wrap(bearing); scratch.epoch[i] = epoch;
      scratch.delay[i] = delay === undefined ? NaN : delay; scratch.range[i] = range;
      scratch.echo[i] = echo; scratch.jamShare[i] = jamShare || 0; scratch.activeShare[i] = activeShare;
      scratch.radius[i] = radius || 0;
      scratch.transient[i] = transient ? 1 : 0; scratch.transmit[i] = transmit;
      scratch.band[i] = band; scratch.bandPower[i] = bandPower; scratch.extra[i] = extra; scratch.extraScale[i] = extraScale;
    };
    return scratch;
  }
  function resolveRayScratch(rays, angularResolution, delayResolution = Infinity, single = false, transient) {
    const order = rays.order;
    order.length = 0;
    for (let i = 0; i < rays.length; i++) if (rays.power[i] > 0 && Number.isFinite(rays.bearing[i]) &&
        (transient === undefined || !!rays.transient[i] === transient)) order.push(i);
    order.sort((a, b) => rays.bearing[a] - rays.bearing[b]);
    if (!order.length) return [];
    let start = 0, largest = -1;
    for (let i = 0; i < order.length; i++) {
      const gap = (rays.bearing[order[(i + 1) % order.length]] - rays.bearing[order[i]] + TAU) % TAU;
      if (gap > largest) { largest = gap; start = (i + 1) % order.length; }
    }
    const groups = [];
    for (let i = 0; i < order.length; i++) {
      const index = order[(start + i) % order.length];
      let group;
      if (single) {
        const last = groups.at(-1)?.at(-1);
        if (last !== undefined && (rays.bearing[index] - rays.bearing[last] + TAU) % TAU <= angularResolution)
          group = groups.at(-1);
      } else for (const candidate of groups) {
        if (Math.abs(wrap(rays.bearing[index] - rays.bearing[candidate[0]])) > angularResolution) continue;
        let eligible = true;
        for (const member of candidate) if (Math.abs(wrap(rays.bearing[index] - rays.bearing[member])) > angularResolution ||
            !Number.isNaN(rays.delay[index]) && !Number.isNaN(rays.delay[member]) &&
              Math.abs(rays.delay[index] - rays.delay[member]) > delayResolution) { eligible = false; break; }
        if (eligible) { group = candidate; break; }
      }
      if (group) group.push(index); else groups.push([index]);
    }
    return groups.map(group => {
      let power = 0, sin = 0, cos = 0, epoch = 0, delay = 0, range = 0, echo = 0, ownJam = 0, ownActive = 0,
        crossSection = 0, delayed = true, bands = null;
      for (const i of group) {
        const p = rays.power[i];
        power += p; sin += p * Math.sin(rays.bearing[i]); cos += p * Math.cos(rays.bearing[i]);
        epoch += p * (rays.epoch[i] || 0); delay += p * (rays.delay[i] || 0);
        range += p * rays.range[i]; echo += rays.echo[i]; ownJam += rays.jamShare[i]; ownActive += rays.activeShare[i];
        crossSection += rays.radius[i] ** 2;
        if (Number.isNaN(rays.delay[i])) delayed = false;
        if (rays.band[i] >= 0) {
          bands ||= new Float64Array(8);
          bands[rays.band[i]] += rays.bandPower[i];
          const extra = rays.extra[i];
          if (extra) for (let band = 0; band < 8; band++) bands[band] += extra[band] * rays.extraScale[i];
        }
      }
      const bearing = Math.atan2(sin, cos);
      let spread = 0;
      for (const i of group) spread += rays.power[i] * wrap(rays.bearing[i] - bearing) ** 2;
      return { power, bearing, epoch: epoch / power, delay: delayed ? delay / power : undefined,
        angularSpread: Math.sqrt(spread / power), range: range / power, echo, ownJam, ownActive, crossSection,
        rayCount: group.length, transmit: rays.transmit[group[0]], ...(bands ? { bands } : {}), ...(transient ? { flash: true } : {}) };
    });
  }
  // Emergency power (drive overdrive). Every drive force read goes through
  // driveRatedForce (via driveForceLimit) so rated force composes with the
  // emergency multiplier in one place.
  // Heat H is "minutes at full emergency": throttle u = F/(n*rated) above 1
  // gives overdrive fraction f = (u-1)/(multiplier-1) in [0,1], dH/dt =
  // f*heatRate. At or below rated, H decays exp(-dt/coolingTime). Burnout is
  // an inhomogeneous Poisson event with rate lambda = hazardCoefficient*f*H^2
  // per simulated second (zero while not overdriven), so cumulative exposure
  // depends only on the heat path: Lambda = k(H1^3 - H0^3), k = hazard/(3 rate).
  // A drive burns out when Lambda reaches its Exp(1) threshold, drawn from a
  // numeric hash of (seed, policy, module serial). Steps never change the odds.
  // Calibrated per typical v15 hull (median 5 drives, so one burnout costs ~20%
  // of thrust): any-drive risk is 0.6%/4.7%/>99% after 1/2/10 min from cold.
  const DRIVE = Object.freeze({ ratedForce: 1.1, emergencyMultiplier: 1.5, heatRate: 1 / 60, coolingTime: 120,
    hazardCoefficient: 6e-5, noisePolicy: "drive-burnout-v1", noisePolicyVersion: 1 });
  const exposureCoefficient = DRIVE.hazardCoefficient / (3 * DRIVE.heatRate);
  function driveRatedForce(drives = 1) { return drives > 0 ? drives * DRIVE.ratedForce : 0; }
  function driveForceLimit(count, emergency = false) {
    return driveRatedForce(count) * (emergency ? DRIVE.emergencyMultiplier : 1);
  }
  // Fraction of rated force actually produced per live drive, 0..multiplier.
  function driveThrottle(force, count) {
    return count > 0 && force > 0 ? Math.min(DRIVE.emergencyMultiplier, force / driveRatedForce(count)) : 0;
  }
  function overdriveFraction(throttle) {
    return throttle > 1 + 1e-9 ? Math.min(1, (throttle - 1) / (DRIVE.emergencyMultiplier - 1)) : 0;
  }
  function heatAfter(heat, fraction, dt) {
    return fraction > 0 ? heat + fraction * DRIVE.heatRate * dt : heat * Math.exp(-dt / DRIVE.coolingTime);
  }
  function exposureBetween(from, to) { return to > from ? exposureCoefficient * (to ** 3 - from ** 3) : 0; }
  // Exact for a constant overdrive fraction over dt; returns the added exposure.
  function advanceHeat(module, fraction, dt) {
    const before = module.heat || 0, after = heatAfter(before, fraction, dt);
    const added = fraction > 0 ? exposureBetween(before, after) : 0;
    if (after > 1e-12 || before) module.heat = after > 1e-12 ? after : 0;
    if (added > 0) module.overdriveExposure = (module.overdriveExposure || 0) + added;
    return added;
  }
  // Integer avalanche hash of numeric words; never string-derived keys.
  function noiseWord(seed, words) {
    let h = Math.imul(((seed >>> 0) ^ 2166136261) >>> 0, 16777619) >>> 0;
    for (const word of words) {
      h = Math.imul((h ^ (word >>> 0)) >>> 0, 16777619) >>> 0;
      h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d) >>> 0; h ^= h >>> 12; h = Math.imul(h, 0x297a2d39) >>> 0; h ^= h >>> 15;
    }
    return h >>> 0;
  }
  // Seed-scrambled module serial: bijective in counter for a fixed seed, so
  // serials are unique within a world and unpredictable without the seed.
  function moduleSerial(seed, counter) { return noiseWord(seed, [0x5e71a1, counter]); }
  function burnoutThreshold(seed, serial) {
    const h = noiseWord(seed, [DRIVE.noisePolicyVersion, serial >>> 0, Math.floor(serial / 4294967296) >>> 0]);
    return -Math.log((h + .5) / 4294967296);
  }
  // Seconds of constant overdrive until the module's threshold is crossed.
  function timeToBurnout(module, fraction, threshold) {
    if (!(fraction > 0)) return Infinity;
    const heat = module.heat || 0, remaining = threshold - (module.overdriveExposure || 0);
    if (remaining <= 0) return 0;
    return (Math.cbrt(heat ** 3 + remaining / exposureCoefficient) - heat) / (fraction * DRIVE.heatRate);
  }
  // Planning forecast: assumes no burnout occurs, reports the conditional
  // probability that at least one listed drive burns out over the segments.
  function forecastHeat(heats, segments) {
    const state = heats.map(heat => ({ heat: heat || 0, peak: heat || 0, exposure: 0 }));
    let overdriveSeconds = 0;
    for (const { fraction, dt } of segments) {
      if (!(dt > 0)) continue;
      if (fraction > 0) overdriveSeconds += dt;
      for (const drive of state) {
        const after = heatAfter(drive.heat, fraction, dt);
        if (fraction > 0) drive.exposure += exposureBetween(drive.heat, after);
        drive.heat = after; drive.peak = Math.max(drive.peak, after);
      }
    }
    const probabilities = state.map(d => 1 - Math.exp(-d.exposure));
    return { heat: state.map(d => d.heat), peakHeat: state.reduce((n, d) => Math.max(n, d.peak), 0), overdriveSeconds,
      // Any listed drive burning out, and the expected number of burnouts.
      burnoutProbability: 1 - Math.exp(-state.reduce((n, d) => n + d.exposure, 0)),
      driveBurnoutProbability: probabilities.reduce((n, p) => Math.max(n, p), 0),
      expectedBurnouts: probabilities.reduce((n, p) => n + p, 0), assumption: "no-burnout" };
  }
  return { MAX_ARC_INPUT, normalizeArcWidth, normalizeArcSettings, EMISSIONS, BREACH_SPOOL_SECONDS, DRIVE, emission, emissionHistory, recordBreachEmission, emissionExposure, retainEmissions,
    allocate, mass, structureMass, signature, radius, layoutModules, distributeBank, bank, resolveReturns, createRayScratch, resolveRayScratch,
    driveRatedForce, driveForceLimit, driveThrottle, overdriveFraction, heatAfter, advanceHeat, noiseWord, moduleSerial, burnoutThreshold, timeToBurnout, forecastHeat };
});
