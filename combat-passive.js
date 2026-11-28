/*
 * Passive bearing/ray fitting, track EKF propagation/update, association gating,
 * delivered contact merging, and track coalescence. Extracted from combat-model.js.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CombatPassive = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  function create(deps) {
    const { DEFAULTS, FAIR_MODULE_PHYSICS, spectralLawApi, wrapAngle, Targeting, Physical } = deps;
  function gravityJacobian(x, y, mu) {
    const r = Math.max(1e-6, Math.hypot(x, y)), k = mu / r ** 3, rr = r * r;
    return [[k * (3 * x * x / rr - 1), k * 3 * x * y / rr],
      [k * 3 * x * y / rr, k * (3 * y * y / rr - 1)]];
  }
  function matrix(n, fn) {
    const rows = new Array(n);
    for (let i = 0; i < n; i++) {
      const row = rows[i] = new Array(n);
      for (let j = 0; j < n; j++) row[j] = fn(i, j);
    }
    return rows;
  }
  const transpose = a => a[0].map((_, j) => a.map(row => row[j]));
  const multiply = (a, b) => a.map(row => b[0].map((_, j) => row.reduce((sum, v, k) => sum + v * b[k][j], 0)));
  const addMatrix = (a, b) => a.map((row, i) => row.map((v, j) => v + b[i][j]));
  function axisSigma(p, start = 0) {
    const a = p[start][start], b = p[start][start + 1], d = p[start + 1][start + 1];
    return Math.sqrt(Math.max(1e-12, (a + d + Math.hypot(a - d, 2 * b)) / 2));
  }
  // Shared with SYSTEM's mobile-bearing triangulator (scaled, pivoted normal equations).
  function solveBearingNormal(matrix, vector, workspace) {
    const n = vector.length, a = workspace?.rows || matrix.map((row, i) => [...row, vector[i]]);
    let threshold;
    if (workspace) {
      let scale = 0;
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          a[i][j] = matrix[i][j];
          scale = Math.max(scale, Math.abs(matrix[i][j]));
        }
        a[i][n] = vector[i];
      }
      threshold = scale * 1e-10;
    } else threshold = Math.max(...matrix.flat().map(Math.abs)) * 1e-10;
    for (let col = 0; col < n; col++) {
      let pivot = col; for (let i = col + 1; i < n; i++) if (Math.abs(a[i][col]) > Math.abs(a[pivot][col])) pivot = i;
      if (Math.abs(a[pivot][col]) <= threshold) return null;
      const swapped = a[col]; a[col] = a[pivot]; a[pivot] = swapped;
      const row = a[col], value = row[col];
      for (let j = col; j <= n; j++) row[j] /= value;
      for (let i = 0; i < n; i++) if (i !== col) {
        const target = a[i], factor = target[col];
        for (let j = col; j <= n; j++) target[j] -= factor * row[j];
      }
    }
    if (!workspace) return a.map(row => row[n]);
    for (let i = 0; i < n; i++) workspace.result[i] = a[i][n];
    return workspace.result;
  }
  function inverseBearingNormal(matrix, workspace) {
    const n = matrix.length, a = workspace?.rows || matrix.map((row, i) => [...row, ...matrix.map((_, j) => +(i === j))]);
    if (workspace) for (let i = 0; i < n; i++) for (let j = 0; j < 2 * n; j++)
      a[i][j] = j < n ? matrix[i][j] : +(i === j - n);
    let scale = 0;
    for (const row of matrix) for (const value of row) scale = Math.max(scale, Math.abs(value));
    const threshold = scale * 1e-10;
    // Pivots depend only on coefficients; each identity column keeps its original arithmetic.
    for (let col = 0; col < n; col++) {
      let pivot = col; for (let i = col + 1; i < n; i++) if (Math.abs(a[i][col]) > Math.abs(a[pivot][col])) pivot = i;
      if (Math.abs(a[pivot][col]) <= threshold) return null;
      const swapped = a[col]; a[col] = a[pivot]; a[pivot] = swapped;
      const row = a[col], value = row[col];
      for (let j = col; j < 2 * n; j++) row[j] /= value;
      for (let i = 0; i < n; i++) if (i !== col) {
        const target = a[i], factor = target[col];
        for (let j = col; j < 2 * n; j++) target[j] -= factor * row[j];
      }
    }
    if (!workspace) return matrix.map((_, i) => a.map(row => row[n + i]));
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) workspace.result[i][j] = a[j][n + i];
    return workspace.result;
  }
  const PASSIVE_CROSS_FIX = Object.freeze({ policy: "delivered-cv-v1", windowSeconds: 8,
    minimumRays: 6, acceleration: 1.65 });
  // Identity registration is outside the numerical fit. Equal digit runs (02/2)
  // retain the same ordinal, as did the former numeric collation.
  // Legal hull IDs put "_" before "-", and case follows the whole primary word.
  function compareEvidenceIds(a, b) {
    a = String(a); b = String(b);
    let i = 0, j = 0, caseOrder = 0;
    while (i < a.length && j < b.length) {
      const x = a.charCodeAt(i), y = b.charCodeAt(j);
      if (x >= 48 && x <= 57 && y >= 48 && y <= 57) {
        let p = i, q = j;
        while (p < a.length && a.charCodeAt(p) >= 48 && a.charCodeAt(p) <= 57) p++;
        while (q < b.length && b.charCodeAt(q) >= 48 && b.charCodeAt(q) <= 57) q++;
        let u = i, v = j;
        while (u < p && a.charCodeAt(u) === 48) u++;
        while (v < q && b.charCodeAt(v) === 48) v++;
        if (p - u !== q - v) return (p - u) - (q - v);
        while (u < p) {
          const digit = a.charCodeAt(u++) - b.charCodeAt(v++);
          if (digit) return digit;
        }
        i = p; j = q;
      } else {
        const upperX = x >= 65 && x <= 90, upperY = y >= 65 && y <= 90;
        const primaryX = upperX ? x + 32 : x === 95 ? 44 : x;
        const primaryY = upperY ? y + 32 : y === 95 ? 44 : y;
        if (primaryX !== primaryY) return primaryX - primaryY;
        if (!caseOrder && x !== y) caseOrder = +upperX - +upperY;
        i++; j++;
      }
    }
    return (a.length - i) - (b.length - j) || caseOrder;
  }
  function ordinalRegistry() { return { ids: new Map(), ordered: [], next: 0 }; }
  const evidenceSources = ordinalRegistry(), evidenceIds = ordinalRegistry(), evidenceKeys = new WeakMap(),
    evidenceIdentity = Symbol("evidenceIdentity");
  function identityOrdinal(registry, id) {
    let value = registry.ids.get(id);
    if (value) return value;
    const list = registry.ordered;
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (compareEvidenceIds(list[mid].id, id) < 0) lo = mid + 1; else hi = mid;
    }
    let order = lo < list.length && !compareEvidenceIds(list[lo].id, id) ? list[lo] : null;
    if (!order) {
      order = { id, ordinal: lo };
      list.splice(lo, 0, order);
      for (let i = lo + 1; i < list.length; i++) list[i].ordinal = i;
    }
    value = { order, token: registry.next++ };
    registry.ids.set(id, value);
    return value;
  }
  function evidenceKey(r) {
    let key = r[evidenceIdentity] || evidenceKeys.get(r);
    if (!key || key.sourceId !== r.sourceId || key.observationId !== r.observationId) {
      const registered = !!key;
      key ||= {};
      key.sourceId = r.sourceId; key.observationId = r.observationId;
      key.source = identityOrdinal(evidenceSources, r.sourceId);
      key.observation = typeof r.observationId === "number" ? null : identityOrdinal(evidenceIds, r.observationId);
      if (!registered) {
        if (Object.isExtensible(r)) Object.defineProperty(r, evidenceIdentity, { value: key });
        else evidenceKeys.set(r, key);
      }
    }
    return key;
  }
  function evidenceOrder(a, b) {
    const epoch = a.epoch - b.epoch;
    if (epoch) return epoch;
    if (a.sourceId === b.sourceId && typeof a.observationId === "number" && typeof b.observationId === "number")
      return a.observationId - b.observationId;
    // Admission refreshes identity; numerical ordering reads the registered ordinals.
    const ka = a[evidenceIdentity] || evidenceKeys.get(a) || evidenceKey(a),
      kb = b[evidenceIdentity] || evidenceKeys.get(b) || evidenceKey(b),
      source = ka.source.order.ordinal - kb.source.order.ordinal;
    if (source) return source;
    return typeof a.observationId === "number" && typeof b.observationId === "number" ?
      a.observationId - b.observationId :
      (ka.observation ||= identityOrdinal(evidenceIds, a.observationId)).order.ordinal -
        (kb.observation ||= identityOrdinal(evidenceIds, b.observationId)).order.ordinal;
  }
  function insertEvidence(rows, r, order = evidenceOrder) {
    const result = rows.slice();
    let lo = 0, hi = result.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (order(result[mid], r) <= 0) lo = mid + 1; else hi = mid;
    }
    result.splice(lo, 0, r);
    return result;
  }
  const evidenceIndexes = new WeakMap();
  function indexEvidence(rows, sorted = false) {
    let index = evidenceIndexes.get(rows);
    if (index && index.length === rows.length) return index;
    const ordered = sorted ? rows : rows.slice();
    if (!sorted) ordered.sort((a, b) => a.epoch - b.epoch);
    const latestBySource = new Map(), scans = new Set();
    for (const r of rows) {
      if (r.sourceId && !(latestBySource.get(r.sourceId)?.epoch > r.epoch)) latestBySource.set(r.sourceId, r);
      if (r.scanId) scans.add(r.scanId);
    }
    index = { ordered, latestBySource, scans, length: rows.length, initiated: new Map() };
    if (sorted) evidenceIndexes.set(rows, index);
    return index;
  }
  function observationOrder(a, b) {
    return typeof a.observationId === "number" && typeof b.observationId === "number" ?
      a.observationId - b.observationId : compareEvidenceIds(a.observationId, b.observationId);
  }
  const trackEvidenceOrder = (a, b) => a.epoch - b.epoch || observationOrder(a, b);
  const passiveCaches = new WeakMap();
  const passiveCacheLimits = { nodes: 256, rays: 256, fits: 4096 };
  const PASSIVE_EXACT_ALTERNATIVES = 8;
  const passiveRayFields = ["kind", "channel", "sourceId", "observationId", "epoch", "receivedAt",
    "deliveredAt", "receiverX", "receiverY", "bearing", "bearingSigma"];
  const passiveFitFields = ["signalPropagation", "c", "assumedAcceleration", "maxSpeed", "rulesVersion"];
  function samePassiveInput(rows, prior, length = rows.length) {
    if (!prior || length !== prior.input.length) return false;
    let offset = 0;
    for (let i = 0; i < length; i++) {
      if (rows[i] !== prior.input[i]) return false;
      for (const field of passiveRayFields)
        if (!Object.is(rows[i][field], prior.values[offset++])) return false;
    }
    return true;
  }
  const passiveSelectionCurrent = (prior, at) => at >= prior.at && at < prior.future &&
    (!prior.rays.length || at - prior.rays[0].epoch <= PASSIVE_CROSS_FIX.windowSeconds);
  function passiveNode(rows, at, prior, owned = false) {
    if (owned) {
      if (rows === prior?.input && passiveSelectionCurrent(prior, at)) return prior;
      let start = 0;
      while (start < rows.length && at - rows[start].epoch > PASSIVE_CROSS_FIX.windowSeconds) start++;
      const rays = start ? rows.slice(start) : rows;
      return { input: rows, rays, at, future: Infinity };
    }
    if (samePassiveInput(rows, prior) && passiveSelectionCurrent(prior, at)) return prior;
    let rays;
    // A unique append sorts after existing equal keys, just like stable Array.sort.
    if (prior && rows.length === prior.input.length + 1 &&
        samePassiveInput(rows, prior, rows.length - 1) && passiveSelectionCurrent(prior, at)) {
      const added = rows.at(-1), accepted = passiveRays([added], at);
      if (accepted.length && !prior.input.some(r => r.sourceId === added.sourceId && r.observationId === added.observationId)) {
        rays = prior.rays.slice();
        let lo = 0, hi = rays.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (evidenceOrder(rays[mid], added) <= 0) lo = mid + 1;
          else hi = mid;
        }
        rays.splice(lo, 0, added);
      }
    }
    rays ||= passiveRays(rows, at);
    const values = [];
    let future = Infinity;
    for (const r of rows) {
      for (const field of passiveRayFields) values.push(r[field]);
      const eligible = r.kind === "bearing" && r.channel === "scout" && r.observationId && r.sourceId &&
        [r.epoch, r.receivedAt, r.deliveredAt, r.receiverX, r.receiverY, r.bearing, r.bearingSigma].every(Number.isFinite) &&
        r.bearingSigma > 0;
      if (eligible && Math.max(r.epoch, r.deliveredAt) > at)
        future = Math.min(future, Math.max(r.epoch, r.deliveredAt));
    }
    return { input: rows.slice(), values, rays, at, future };
  }
  function addUniqueRay(unique, r) {
    const source = evidenceKey(r).source.token;
    let observations = unique.sources.get(source);
    if (!observations) unique.sources.set(source, observations = new Map());
    const index = observations.get(r.observationId);
    if (index === undefined) {
      observations.set(r.observationId, unique.rows.length); unique.rows.push(r);
    } else if (unique.rows[index].deliveredAt > r.deliveredAt) unique.rows[index] = r;
  }
  function passiveRays(rows, at) {
    const unique = { sources: new Map(), rows: [] };
    for (const r of rows.slice().sort(evidenceOrder)) {
      if (r.kind !== "bearing" || r.channel !== "scout" || !r.observationId || !r.sourceId ||
          ![r.epoch, r.receivedAt, r.deliveredAt, r.receiverX, r.receiverY, r.bearing, r.bearingSigma].every(Number.isFinite) ||
          r.deliveredAt > at || r.epoch > at || r.bearingSigma <= 0 ||
          at - r.epoch > PASSIVE_CROSS_FIX.windowSeconds) continue;
      addUniqueRay(unique, r);
    }
    return unique.rows.sort(evidenceOrder);
  }
  function appendPassiveRay(rows, r, at) {
    let first = 0;
    while (first < rows.length && at - rows[first].epoch > PASSIVE_CROSS_FIX.windowSeconds) first++;
    const retained = first ? rows.slice(first) : rows;
    if (r.kind !== "bearing" || r.channel !== "scout" || !r.observationId || !r.sourceId ||
      ![r.epoch, r.receivedAt, r.deliveredAt, r.receiverX, r.receiverY, r.bearing, r.bearingSigma].every(Number.isFinite) ||
      r.deliveredAt > at || r.epoch > at || r.bearingSigma <= 0 || at - r.epoch > PASSIVE_CROSS_FIX.windowSeconds) return retained;
    evidenceKey(r);
    return insertEvidence(retained, r);
  }
  function mergePassiveRays(left, right) {
    const ordered = [], unique = { sources: new Map(), rows: [] };
    let i = 0, j = 0;
    while (i < left.length || j < right.length) {
      const r = j === right.length || i < left.length && evidenceOrder(left[i], right[j]) <= 0 ?
        left[i++] : right[j++];
      ordered.push(r);
      addUniqueRay(unique, r);
    }
    return unique.rows.length === ordered.length ? ordered : unique.rows.sort(evidenceOrder);
  }
  // Normalized delivered band shares, computed once per node rather than once per candidate pair.
  function passiveSpectrumShares(spectrum) {
    if (!spectrum?.snr) return null; // Missing/weak bands cannot establish a distinction.
    const shares = spectrum.snr.map(v => Math.max(0, v)), sum = shares.reduce((n, v) => n + v, 0);
    if (sum < 6) return null;
    for (let i = 0; i < shares.length; i++) shares[i] /= sum;
    return { shares, sum };
  }
  function passiveSpectrumCompatible(a, b) {
    if (!a || !b) return true;
    const sa = a.sum, sb = b.sum;
    let chi = 0;
    for (let i = 0; i < a.shares.length; i++) {
      const x = a.shares[i], y = b.shares[i];
      chi += (x - y) ** 2 / (2 / sa ** 2 + 2 / sb ** 2 + (.1 * (x + y)) ** 2);
    }
    return chi <= 9 * a.shares.length;
  }
  function fitPassiveBearings(rows, at, c = DEFAULTS) {
    const rays = passiveRays(rows, at);
    return passiveFitResult(fitPassiveRays(rays, c), rays);
  }
  function passiveBaseline(rays) {
    let baseline = 0;
    for (let i = 0; i < rays.length; i++) {
      const r = rays[i], x = r.receiverX, y = r.receiverY, id = r.sourceId;
      for (let j = i + 1; j < rays.length; j++) {
        const q = rays[j];
        if (q.sourceId === id) continue;
        const dx = q.receiverX - x, dy = q.receiverY - y, d2 = dx * dx + dy * dy;
        if (d2 > baseline) baseline = d2;
      }
    }
    return Math.sqrt(baseline);
  }
  function passiveFitResult(fit, rays) {
    if (!fit) return null;
    const baseline = passiveBaseline(rays);
    return { x: fit.x, y: fit.y, vx: fit.vx, vy: fit.vy, epoch: fit.epoch, covariance: fit.covariance,
      positionSigma: fit.positionSigma, velocitySigma: fit.velocitySigma, baseline,
      rays: fit.rays, origins: fit.origins, residual: fit.residual,
      status: fit.positionSigma * 3 < fit.nearestRange && baseline > 0 ? "localized" : "poor-geometry" };
  }
  const PASSIVE_RAY_STRIDE = 10, PASSIVE_FIT_STRIDE = 28;
  function packPassiveRays(rays) {
    const data = new Float64Array(rays.length * PASSIVE_RAY_STRIDE);
    for (let i = 0; i < rays.length; i++) {
      const r = rays[i], row = i * PASSIVE_RAY_STRIDE;
      data[row] = r.epoch; data[row + 1] = r.receiverX; data[row + 2] = r.receiverY;
      data[row + 3] = r.bearingSigma; data[row + 4] = -Math.sin(r.bearing); data[row + 5] = Math.cos(r.bearing);
      data[row + 6] = evidenceKey(r).source.token; data[row + 7] = r.bearing;
      data[row + 8] = r.angularSpread || 0; data[row + 9] = r.angularResolution || 0;
    }
    return data;
  }
  const passiveFitScratch = {
    normal: matrix(4, () => 0), rhs: [0, 0, 0, 0], covariance: matrix(4, () => 0),
    solve: { rows: Array.from({ length: 4 }, () => Array(5)), result: Array(4) },
    inverse: { rows: Array.from({ length: 4 }, () => Array(8)), result: matrix(4, () => 0) },
    delays: new Float64Array(256), weights: new Float64Array(256), geometry: new Float64Array(256),
    result: new Float64Array(PASSIVE_FIT_STRIDE), origins: new Float64Array(256), originCounts: new Uint32Array(256),
  };
  function passiveDelayAt(data, row, index, estimate, x, y, epoch, span, instant, lightSpeed, delays) {
    if (!estimate || instant) return 0;
    const receivedAt = data[row], rx = data[row + 1], ry = data[row + 2], ux = estimate[2], uy = estimate[3];
    const vx = ux / span, vy = uy / span, elapsed = receivedAt - epoch,
      dx = x + vx * elapsed - rx, dy = y + vy * elapsed - ry,
      a = lightSpeed * lightSpeed - vx * vx - vy * vy;
    if (a > 0 && Number.isFinite(a)) {
      const b = dx * vx + dy * vy, distance2 = dx * dx + dy * dy,
        root = Math.sqrt(b * b + a * distance2);
      const delay = distance2 === 0 ? 0 : b >= 0 ? distance2 / (root + b) : (root - b) / a;
      if (Number.isFinite(delay)) return delays[index] = delay;
    }
    let delay = delays[index];
    for (let i = delay ? 2 : 4; i > 0; i--) {
      const dt = (receivedAt - delay - epoch) / span, dx = x + ux * dt - rx, dy = y + uy * dt - ry;
      delay = Math.sqrt(dx * dx + dy * dy) / lightSpeed;
    }
    return delays[index] = delay;
  }
  function passiveFitObject(data, offset = 0) {
    return { x: data[offset], y: data[offset + 1], vx: data[offset + 2], vy: data[offset + 3],
      epoch: data[offset + 4], positionSigma: data[offset + 5], velocitySigma: data[offset + 6],
      rays: data[offset + 7], origins: data[offset + 8], residual: data[offset + 9], nearestRange: data[offset + 10],
      covariance: matrix(4, (i, j) => data[offset + 12 + i * 4 + j]) };
  }
  // The numerical path reads published ray columns through ordered indices.
  // Only callers at the object/publication boundary materialize a fit object.
  function fitPassiveRays(rays, c, data = packPassiveRays(rays), indices = null, output = null, offset = 0, length = rays?.length) {
    const w = passiveFitScratch, stride = PASSIVE_RAY_STRIDE;
    if (length > w.origins.length) {
      const capacity = 2 ** Math.ceil(Math.log2(length));
      w.origins = new Float64Array(capacity); w.originCounts = new Uint32Array(capacity);
    }
    const origins = w.origins, originCounts = w.originCounts;
    let originCount = 0;
    for (let i = 0; i < length; i++) {
      const source = data[(indices ? indices[i] : i) * stride + 6];
      let j = 0;
      while (j < originCount && origins[j] !== source) j++;
      if (j === originCount) { origins[j] = source; originCounts[j] = 0; originCount++; }
      originCounts[j]++;
    }
    if (originCount < 2 || length < PASSIVE_CROSS_FIX.minimumRays) return null;
    for (let i = 0; i < originCount; i++) if (originCounts[i] < 3) return null;
    const first = (indices ? indices[0] : 0) * stride, last = (indices ? indices[length - 1] : length - 1) * stride;
    const epoch = data[last], span = Math.max(.1, epoch - data[first]);
    const referenceX = data[first + 1], referenceY = data[first + 2];
    const acceleration = c.rulesVersion >= 20 ? PASSIVE_RESOLUTION.acceleration :
      Math.max(c.assumedAcceleration || 0, PASSIVE_CROSS_FIX.acceleration);
    const instant = c.signalPropagation === "instant-v1", lightSpeed = c.c;
    // Light-time fixed point, warm-started from this ray's previous iterate:
    // the map contracts by |v|/c, so two steps from the last delay suffice.
    if (length > w.delays.length) {
      const capacity = 2 ** Math.ceil(Math.log2(length));
      w.delays = new Float64Array(capacity); w.weights = new Float64Array(capacity); w.geometry = new Float64Array(capacity);
    }
    const delays = w.delays;
    delays.fill(0, 0, length);
    const geometry = w.geometry;
    for (let i = 0; i < length; i++) {
      const row = (indices ? indices[i] : i) * stride, nx = data[row + 4], ny = data[row + 5];
      geometry[i] = nx * (data[row + 1] - referenceX) + ny * (data[row + 2] - referenceY);
    }
    const normal = w.normal, rhs = w.rhs, weights = w.weights;
    let estimate = null;
    // Same CV line-normal fit, light-time iteration and chi inflation as SYSTEM mobile rays.
    for (let iteration = 0; iteration < 6; iteration++) {
      let n00 = 0, n01 = 0, n02 = 0, n03 = 0, n11 = 0, n12 = 0, n13 = 0, n22 = 0, n23 = 0, n33 = 0;
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0;
      const estimateX = estimate ? referenceX + estimate[0] : 0, estimateY = estimate ? referenceY + estimate[1] : 0;
      for (let index = 0; index < length; index++) {
        const row = (indices ? indices[index] : index) * stride;
        const dt = data[row] - passiveDelayAt(data, row, index, estimate, estimateX, estimateY, epoch, span, instant, lightSpeed, delays) - epoch;
        const nx = data[row + 4], ny = data[row + 5];
        const ux = nx * dt / span, uy = ny * dt / span;
        let range = 20000;
        if (estimate) {
          const dx = estimateX + estimate[2] * dt / span - data[row + 1], dy = estimateY + estimate[3] * dt / span - data[row + 2];
          range = Math.sqrt(dx * dx + dy * dy);
        }
        const variance = Math.max(1e-6, (range * data[row + 3]) ** 2 + (.5 * acceleration * dt ** 2) ** 2);
        const value = geometry[index];
        weights[index] = variance;
        b0 += nx * value / variance;
        n00 += nx * nx / variance; n01 += nx * ny / variance; n02 += nx * ux / variance; n03 += nx * uy / variance;
        b1 += ny * value / variance;
        n11 += ny * ny / variance; n12 += ny * ux / variance; n13 += ny * uy / variance;
        b2 += ux * value / variance;
        n22 += ux * ux / variance; n23 += ux * uy / variance;
        b3 += uy * value / variance;
        n33 += uy * uy / variance;
      }
      normal[0][0] = n00; normal[0][1] = normal[1][0] = n01;
      normal[0][2] = normal[2][0] = n02; normal[0][3] = normal[3][0] = n03;
      normal[1][1] = n11; normal[1][2] = normal[2][1] = n12; normal[1][3] = normal[3][1] = n13;
      normal[2][2] = n22; normal[2][3] = normal[3][2] = n23; normal[3][3] = n33;
      rhs[0] = b0; rhs[1] = b1; rhs[2] = b2; rhs[3] = b3;
      estimate = solveBearingNormal(normal, rhs, w.solve);
      if (!estimate || !Number.isFinite(estimate[0]) || !Number.isFinite(estimate[1]) ||
          !Number.isFinite(estimate[2]) || !Number.isFinite(estimate[3])) return null;
    }
    const inverse = inverseBearingNormal(normal, w.inverse);
    if (!inverse) return null;
    const x = estimate[0], y = estimate[1], ux = estimate[2], uy = estimate[3], vx = ux / span, vy = uy / span;
    const targetX = referenceX + x, targetY = referenceY + y;
    if (Math.hypot(vx, vy) > (c.maxSpeed || DEFAULTS.maxSpeed) * 1.5) return null;
    let chi = 0, nearestRange = Infinity;
    for (let i = 0; i < length; i++) {
      const row = (indices ? indices[i] : i) * stride, nx = data[row + 4], ny = data[row + 5];
      const dt = data[row] - passiveDelayAt(data, row, i, estimate, targetX, targetY, epoch, span, instant, lightSpeed, delays) - epoch;
      const dx = targetX + vx * dt - data[row + 1], dy = targetY + vy * dt - data[row + 2];
      if (dx * ny + dy * -nx <= 0) return null;
      chi += (nx * dx + ny * dy) ** 2 / weights[i];
      nearestRange = Math.min(nearestRange, Math.hypot(dx, dy));
    }
    if (chi / length > 9) return null;
    const inflation = Math.max(1, chi / Math.max(1, length - 4)), covariance = w.covariance;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++)
      covariance[i][j] = inverse[i][j] * inflation / (i >= 2 ? span : 1) / (j >= 2 ? span : 1);
    // Unknown acceleration is correlated across the fit; it must not average away with ray count.
    for (let i = 0; i < 4; i++) covariance[i][i] += (i < 2 ?
      acceleration * span ** 2 / 8 : acceleration * span / 2) ** 2;
    const positionSigma = axisSigma(covariance), velocitySigma = axisSigma(covariance, 2);
    if (!Number.isFinite(positionSigma) || !Number.isFinite(velocitySigma)) return null;
    const out = output || w.result;
    out[offset] = targetX; out[offset + 1] = targetY; out[offset + 2] = vx; out[offset + 3] = vy;
    out[offset + 4] = epoch; out[offset + 5] = positionSigma; out[offset + 6] = velocitySigma;
    out[offset + 7] = length; out[offset + 8] = originCount; out[offset + 9] = chi / length; out[offset + 10] = nearestRange;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) out[offset + 12 + i * 4 + j] = covariance[i][j];
    return output ? true : passiveFitObject(out);
  }
  function passiveCrossFixes(contacts, at, c = DEFAULTS, receiver = null, owned = false) {
    let cache, retained;
    if (receiver && Number.isFinite(at)) {
      cache = passiveCaches.get(receiver);
      if (!cache) {
        cache = { nodes: new Map(), pairs: new Map(), groups: new Map(), fits: 0 };
        passiveCaches.set(receiver, cache);
      }
      if (!cache.policy || !owned && passiveFitFields.some((field, i) => !Object.is(c[field], cache.policy[i]))) {
        cache.policy = passiveFitFields.map(field => c[field]);
        cache.pairs.clear(); cache.groups.clear(); cache.joint = null; cache.tracks = null;
        cache.picture = null; cache.schedule = null; cache.fits = 0;
      }
      retained = new Map();
    }
    const nodes = contacts.filter(q => !q._crossFix && !q.mergedInto && q.kind === "bearing")
      .map(q => {
        const rows = q._passiveRays || [];
        const reusable = cache && rows.length <= passiveCacheLimits.rays &&
          (owned || rows.every(r => typeof r.sourceId === "string" &&
            (typeof r.observationId === "string" || Number.isSafeInteger(r.observationId))));
        const entry = reusable ? passiveNode(rows, at, retained.get(q) || cache.nodes.get(q), owned) : null;
        const rays = entry ? entry.rays : passiveRays(rows, at);
        if (entry && rays.length >= 3 && retained.size < passiveCacheLimits.nodes) retained.set(q, entry);
        return { contact: q, rays, entry: retained?.get(q),
          sourceId: q.sourceId, layer: q.layer, merges: q.mergedFrom?.length || 0 };
      })
      .filter(q => q.rays.length >= 3)
      .sort((a, b) => compareEvidenceIds(a.contact.id, b.contact.id));
    if (cache) {
      cache.nodes = retained;
      const active = new Set(retained.values());
      for (const [left, pairs] of cache.pairs) {
        if (!active.has(left)) { cache.fits -= pairs.size; cache.pairs.delete(left); continue; }
        for (const right of pairs.keys()) if (!active.has(right)) { pairs.delete(right); cache.fits--; }
      }
    }
    if (c.rulesVersion >= 20) return passiveResolvedGroups(nodes, at, c, cache, owned, contacts);
    const fitPair = (a, b) => {
      const prior = a.entry && b.entry && cache?.pairs.get(a.entry);
      if (prior?.has(b.entry)) return prior.get(b.entry);
      // Pair edges consume validity only; baseline/status are needed by published group fits.
      const fit = fitPassiveRays(mergePassiveRays(a.rays, b.rays), c);
      if (a.entry && b.entry && cache.fits < passiveCacheLimits.fits) {
        if (!cache.pairs.has(a.entry)) cache.pairs.set(a.entry, new Map());
        cache.pairs.get(a.entry).set(b.entry, fit); cache.fits++;
      }
      return fit;
    };
    // Connectivity alone decides components and ambiguity, so a pair already joined through
    // verified edges is not refit. Work per call is O(nodes) successful fits plus the
    // incompatible pairs that remain disconnected, instead of every compatible pair.
    const count = nodes.length, parent = new Int32Array(count), firstFit = new Array(count).fill(null);
    const spectra = nodes.map(n => passiveSpectrumShares(n.rays.at(-1).spectrum));
    for (let i = 0; i < count; i++) parent[i] = i;
    const root = i => {
      while (parent[i] !== i) i = parent[i] = parent[parent[i]];
      return i;
    };
    const candidate = (i, j) => {
      const a = nodes[i].contact, b = nodes[j].contact;
      return a.sourceId !== b.sourceId && (a.layer ?? 0) === (b.layer ?? 0) &&
        passiveSpectrumCompatible(spectra[i], spectra[j]);
    };
    const tested = new Map(), edgeFrom = [];
    for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
      const left = root(i), right = root(j);
      if (left === right || !candidate(i, j)) continue;
      const fit = fitPair(nodes[i], nodes[j]);
      tested.set(i * count + j, fit);
      if (!fit) continue;
      edgeFrom.push(i);
      firstFit[i] ||= fit; firstFit[j] ||= fit;
      parent[Math.max(left, right)] = Math.min(left, right);
    }
    const components = new Map();
    for (let i = 0; i < count; i++) {
      const r = root(i);
      if (!components.has(r)) components.set(r, []);
      components.get(r).push(i);
    }
    const verified = new Map();
    for (const i of edgeFrom) { const r = root(i); verified.set(r, (verified.get(r) || 0) + 1); }
    const result = [], groups = new Map();
    for (const [r, group] of components) {
      if (group.length < 2) continue;
      const members = group.map(n => nodes[n]), origins = members.map(n => n.contact.sourceId);
      const ambiguous = new Set(origins).size !== origins.length;
      // Small components enumerate their compatible associations exactly; larger ones report
      // the verified spanning count as a labelled lower bound.
      const exact = group.length <= PASSIVE_EXACT_ALTERNATIVES;
      let alternatives = verified.get(r);
      if (exact) {
        alternatives = 0;
        for (let x = 0; x < group.length; x++) for (let y = x + 1; y < group.length; y++) {
          const i = group[x], j = group[y];
          if (!candidate(i, j)) continue;
          const fit = tested.has(i * count + j) ? tested.get(i * count + j) : fitPair(nodes[i], nodes[j]);
          if (fit) alternatives++;
        }
      }
      const rays = members.flatMap(n => n.rays);
      const entries = members.map(n => n.entry), reusable = cache && entries.every(Boolean);
      const prior = reusable ? cache.groups.get(entries[0]) : null;
      let fit = null;
      if (!ambiguous) {
        fit = prior && prior.entries.length === entries.length && entries.every((entry, i) => entry === prior.entries[i]) ?
          prior.fit : members.length === 2 ?
            passiveFitResult(firstFit[group[0]], mergePassiveRays(members[0].rays, members[1].rays)) :
            fitPassiveBearings(rays, at, c);
        if (reusable) groups.set(entries[0], { entries, fit });
      }
      result.push({ contacts: members.map(n => n.contact), rays,
        status: ambiguous ? "ambiguous" : fit?.status || "inconsistent",
        alternatives, alternativesExact: exact,
        fit: fit ? { ...fit, covariance: fit.covariance.map(row => row.slice()) } : null });
    }
    if (cache) cache.groups = groups;
    return result;
  }
  // Rules v20 resolution-limited passive pictures (R82, spec #passive-resolution).
  // A hypothesis takes at most one node per source. After confirmed hypotheses
  // claim nodes, the remaining pairs qualify only when mutually unique.
  // v20 maneuver allowance: the public catalogue's maximum achievable acceleration,
  // an all-drive hull at emergency power (hull mass and other modules only add mass).
  const PASSIVE_RESOLUTION = Object.freeze({ policy: "resolution-limited-v8", k: 3,
    revalidationSeconds: 2, innovationChi2: 9,
    rivalDistance2: 11.83, footprintRatio: 2, rateSigmaPerSecond: 2, acceleration: Physical.DRIVE.emergencyMultiplier *
      FAIR_MODULE_PHYSICS.drive.maxForce / (FAIR_MODULE_PHYSICS.drive.mass + FAIR_MODULE_PHYSICS.hull.mass) });
  const passivePolicy = c => c.rulesVersion >= 20 ? PASSIVE_RESOLUTION.policy : PASSIVE_CROSS_FIX.policy;
  function acceptedMeasurement(message, at) {
    const measurement = { v: message.v === 2 ? 2 : 1, observationId: message.observationId, epoch: message.epoch,
      receivedAt: message.receivedAt, deliveredAt: message.deliveredAt, acceptedAt: message.acceptedAt ?? at };
    for (const key of ["exposureAt", "sentAt", "transmitAt", "sourceId", "sensorSourceId",
      "sensorModuleIds", "exposureId", "scanId", "numericLayout", "noisePolicy",
      "sourcePhase", "phase", "topology", "sourceRevision", "receiverX", "receiverY",
      "bearingSigma", "measuredPower", "measuredSNR", "measuredNoise", "measurementRangeEstimateKm"])
      if (message[key] !== undefined) measurement[key] = message[key];
    const origin = message.originReceiverId ?? message.sourceId ?? message.receiverId;
    if (origin !== undefined) measurement.originReceiverId = origin;
    return measurement;
  }
  function publishPassiveFixes(obs, receiver, t, c, context) {
    const Spectral = spectralLawApi();
    const resolved = c.rulesVersion >= 20, policy = passivePolicy(c);
    const groups = passiveCrossFixes(obs.contacts, t, c, context.cacheOwner || (resolved ? obs.contacts : obs), true);
    // Exclusive hypotheses claim each prior fix once, by greatest shared support.
    let liveNode, claimed, published;
    if (resolved) {
      groups.sort((a, b) => (b.status === "localized") - (a.status === "localized"));
      const byId = new Map(obs.contacts.map(q => [q.id, q]));
      liveNode = id => {
        for (let q = byId.get(id), depth = 0; q && depth < 64; q = byId.get(q.mergedInto), depth++)
          if (!q.mergedInto) return q.id;
        return id;
      };
      claimed = new Set(); published = [];
    }
    for (const group of groups) {
      const ids = group.contacts.map(q => q.id), localized = group.status === "localized";
      const rays = localized && !resolved ? group.rays.slice().sort(evidenceOrder) : group.rays;
      let firstRayEpoch = Infinity, lastRayEpoch = -Infinity, baselineKm = group.fit?.baseline;
      const origins = new Set();
      for (const r of rays) {
        origins.add(r.sourceId);
        if (r.epoch < firstRayEpoch) firstRayEpoch = r.epoch;
        if (r.epoch > lastRayEpoch) lastRayEpoch = r.epoch;
      }
      if (baselineKm === undefined) {
        baselineKm = -Infinity;
        for (const a of group.contacts) for (const b of group.contacts) {
          const d = Math.hypot(a.receiverX - b.receiverX, a.receiverY - b.receiverY);
          if (d > baselineKm || Number.isNaN(d)) baselineKm = d;
          if (Number.isNaN(baselineKm)) break;
        }
      }
      if (!rays.length) firstRayEpoch = lastRayEpoch = null;
      const meta = { policy, status: group.status,
        rayCount: rays.length, originCount: origins.size,
        members: ids.slice(0, 8), omittedMembers: Math.max(0, ids.length - 8),
        firstRayEpoch, lastRayEpoch, baselineKm,
        epochSpreadSeconds: rays.length ? lastRayEpoch - firstRayEpoch : NaN,
        ...(group.status === "ambiguous" ? { alternatives: group.alternatives,
          alternativesKind: group.alternativesExact ? "compatible-bearing-associations" :
            "compatible-bearing-associations-lower-bound" } : {}),
        ...(resolved ? { emitters: "1+", sources: group.sources, extentSigma: group.extentSigma,
          ...(group.suspect ? { suspect: true, pendingRays: group.pendingRays } : {}) } : {}) };
      for (const q of group.contacts) q.crossFix = meta;
      let prior = obs.contacts.filter(q => q._crossFix && !q.mergedInto &&
        q._crossFix.contacts.some(id => ids.includes(id)));
      if (resolved) {
        const shared = q => q._crossFix.contacts.reduce((n, id) => n + ids.includes(liveNode(id)), 0);
        prior = obs.contacts.filter(q => q._crossFix && !q.mergedInto && !claimed.has(q) && shared(q) > 0)
          .sort((a, b) => shared(b) - shared(a) || a.createdAt - b.createdAt || compareEvidenceIds(a.id, b.id));
        if (localized) prior = prior.slice(0, 1);
        for (const q of prior) claimed.add(q);
      }
      if (group.status !== "localized") {
        if (group.status === "ambiguous") for (const q of prior) {
          const bearing = group.contacts.find(q => q.sourceId === receiver.id) || group.contacts[0];
          Object.assign(q, { kind: "bearing", x: null, y: null, vx: 0, vy: 0,
            positionSigma: null, velocitySigma: null, crossFix: meta,
            bearing: bearing.bearing, bearingSigma: bearing.bearingSigma,
            receiverX: bearing.receiverX, receiverY: bearing.receiverY, sourceId: bearing.sourceId });
          delete q.covariance; delete q._anchor;
        }
        continue;
      }
      let contact = resolved ? prior[0] : prior.find(q => q._crossFix.contacts.every(id => ids.includes(id)));
      const latest = rays.at(-1), identity = rays.map(r => `${r.sourceId}:${r.observationId}`);
      if (resolved && contact) published.push({ contact, ids });
      if (contact && contact._crossFix.evidence.length === identity.length &&
          identity.every((id, i) => contact._crossFix.evidence[i] === id) && contact.kind === "track" && !group.suspect) continue;
      if (!contact) {
        contact = { id: context.newContact(obs, receiver, t), observerId: receiver.id, createdAt: t, estimatedDamage: 0 };
        obs.contacts.push(contact);
        if (resolved) published.push({ contact, ids });
      }
      const fit = group.fit;
      const state = { x: fit.x, y: fit.y, vx: fit.vx, vy: fit.vy, epoch: fit.epoch, covariance: fit.covariance,
        positionSigma: fit.positionSigma, velocitySigma: fit.velocitySigma };
      for (const key of ["measurement", "measurementEpoch", "stateEpoch", "evidenceIds", "evidenceIdsOmitted"])
        delete contact[key];
      Object.assign(contact, state, { kind: "track", layer: group.contacts[0].layer ?? 0,
        channel: "passive-cross-fix", observations: fit.rays, confidence: .7,
        receivedAt: Math.max(...rays.map(r => r.receivedAt)), deliveredAt: Math.max(...rays.map(r => r.deliveredAt)),
        observationId: latest.observationId, sourceId: receiver.id, estimateReceiverId: receiver.id,
        _measurement: group.suspect ? contact._measurement || acceptedMeasurement(latest, latest.deliveredAt) :
          acceptedMeasurement(latest, t), _anchor: state, _evidence: undefined,
        _crossFix: { contacts: ids, evidence: identity }, crossFix: meta,
        provenance: { kind: "passive-cross-fix", policy } });
      contact.origin = { observerId: receiver.id, trackId: contact.id };
      contact.lineage = [];
      contact.bands = undefined;
      for (const r of rays) if (r.spectrum)
        contact.bands = Spectral.fuseBands(contact.bands, r.spectrum, r.exposureAt ?? r.epoch, r.measuredSNR);
      context.changed(obs);
    }
    if (resolved) for (const q of obs.contacts) {
      if (!q._crossFix || q.mergedInto || claimed.has(q) || q.kind !== "track") continue;
      const nodes = q._crossFix.contacts.map(liveNode);
      const host = published.find(p => p.contact !== q && nodes.every(id => p.ids.includes(id)));
      if (!host) continue;
      q.mergedInto = host.contact.id; q.retiredAt = t;
      host.contact.mergedFrom = [...new Set([...(host.contact.mergedFrom || []), q.id, ...(q.mergedFrom || [])])].sort();
      q.mergeDiagnostic = host.contact.lastMerge = { survivorId: host.contact.id, retiredId: q.id, time: t,
        reason: "unresolved-passive-fix-merge" };
      context.changed(obs);
    }
  }
  // Wilson–Hilferty 99% χ² quantile.
  const chiSquare99 = dof => dof * (1 - 2 / (9 * dof) + 2.326 * Math.sqrt(2 / (9 * dof))) ** 3;
  function passiveLinearSummary(rays) {
    const last = rays.at(-1), epoch = last.epoch, origin = last.bearing;
    let w = 0, wt = 0, wtt = 0, wb = 0, wtb = 0;
    for (const r of rays) {
      const weight = 1 / (r.bearingSigma * r.bearingSigma), t = r.epoch - epoch;
      const b = origin + wrapAngle(r.bearing - origin);
      w += weight; wt += weight * t; wtt += weight * t * t; wb += weight * b; wtb += weight * t * b;
    }
    const det = w * wtt - wt * wt;
    return det > 0 ? [epoch, (wtt * wb - wt * wtb) / det, (w * wtb - wt * wb) / det,
      Math.sqrt(wtt / det), Math.sqrt(w / det)] : [epoch, origin, 0, last.bearingSigma, Infinity];
  }
  function passivePictureWork(nodes) {
    let length = 0;
    const starts = new Int32Array(nodes.length), sizes = new Int32Array(nodes.length), sourceOrders = new Int32Array(nodes.length);
    for (const node of nodes) for (const r of node.rays) evidenceKey(r);
    for (let i = 0; i < nodes.length; i++) {
      starts[i] = length; sizes[i] = nodes[i].rays.length; length += sizes[i];
      sourceOrders[i] = evidenceKey(nodes[i].rays[0]).source.order.ordinal;
    }
    const data = new Float64Array(length * PASSIVE_RAY_STRIDE), refs = new Array(length);
    for (let i = 0; i < nodes.length; i++) {
      data.set(nodes[i].entry ? (nodes[i].entry.numeric ||= packPassiveRays(nodes[i].rays)) : packPassiveRays(nodes[i].rays),
        starts[i] * PASSIVE_RAY_STRIDE);
      for (let j = 0; j < sizes[i]; j++) refs[starts[i] + j] = nodes[i].rays[j];
    }
    return { data, refs, starts, sizes, sourceOrders, indices: new Int32Array(length), cursors: new Int32Array(nodes.length),
      fits: new Float64Array(64 * PASSIVE_FIT_STRIDE), valid: [], members: [], ordered: [], next: [], heads: new Map() };
  }
  function orderPassiveIndices(work, members) {
    const { starts, sizes, cursors, data, sourceOrders, indices, refs } = work;
    const n = members.length;
    if (n === 2) {
      const m0 = members[0], m1 = members[1];
      let i0 = starts[m0], i1 = starts[m1];
      const e0 = i0 + sizes[m0], e1 = i1 + sizes[m1], s0 = sourceOrders[m0], s1 = sourceOrders[m1];
      let k = 0;
      while (i0 < e0 && i1 < e1) {
        const dt = data[i0 * PASSIVE_RAY_STRIDE] - data[i1 * PASSIVE_RAY_STRIDE];
        if (dt < 0 || !dt && (s0 < s1 || s0 === s1 && evidenceOrder(refs[i0], refs[i1]) < 0))
          indices[k++] = i0++;
        else indices[k++] = i1++;
      }
      while (i0 < e0) indices[k++] = i0++;
      while (i1 < e1) indices[k++] = i1++;
      return k;
    }
    let length = 0;
    for (let i = 0; i < n; i++) { const m = members[i]; cursors[m] = 0; length += sizes[m]; }
    for (let k = 0; k < length; k++) {
      let best = -1;
      for (let i = 0; i < n; i++) {
        const m = members[i];
        if (cursors[m] === sizes[m]) continue;
        if (best < 0) { best = m; continue; }
        const a = starts[m] + cursors[m], b = starts[best] + cursors[best];
        const dt = data[a * PASSIVE_RAY_STRIDE] - data[b * PASSIVE_RAY_STRIDE];
        if (dt < 0 || !dt && (sourceOrders[m] < sourceOrders[best] ||
          sourceOrders[m] === sourceOrders[best] && evidenceOrder(refs[a], refs[b]) < 0)) best = m;
      }
      indices[k] = starts[best] + cursors[best]++;
    }
    return length;
  }
  function passiveNumericBaseline(work, length) {
    const { indices, data } = work, stride = PASSIVE_RAY_STRIDE;
    let baseline = 0;
    for (let i = 0; i < length; i++) for (let j = i + 1; j < length; j++) {
      const a = indices[i] * stride, b = indices[j] * stride;
      if (data[a + 6] === data[b + 6]) continue;
      const dx = data[a + 1] - data[b + 1], dy = data[a + 2] - data[b + 2], d2 = dx * dx + dy * dy;
      if (d2 > baseline) baseline = d2;
    }
    return Math.sqrt(baseline);
  }
  function decimalOrder(a, b) {
    let pa = 1, pb = 1;
    while (a >= pa * 10) pa *= 10;
    while (b >= pb * 10) pb *= 10;
    while (pa && pb) {
      const x = Math.floor(a / pa), y = Math.floor(b / pb);
      if (x !== y) return x - y;
      a -= x * pa; b -= y * pb; pa = Math.floor(pa / 10); pb = Math.floor(pb / 10);
    }
    return pa - pb;
  }
  const passiveRecursiveScratch = { covariance: matrix(4, () => 0), h: Array(4), ph: Array(4) };
  function propagatePassiveTrack(fit, epoch) {
    const dt = epoch - fit.epoch, p = fit.covariance, w = passiveRecursiveScratch;
    const acceleration2 = PASSIVE_RESOLUTION.acceleration ** 2;
    if (dt > 0) {
      fit.x += fit.vx * dt; fit.y += fit.vy * dt; fit.epoch = epoch;
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++)
        w.covariance[i][j] = p[i][j] + (i < 2 ? dt * p[i + 2][j] : 0) +
          (j < 2 ? dt * p[i][j + 2] : 0) + (i < 2 && j < 2 ? dt * dt * p[i + 2][j + 2] : 0);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) p[i][j] = w.covariance[i][j];
      for (let i = 0; i < 2; i++) {
        p[i][i] += acceleration2 * dt ** 4 / 4;
        p[i][i + 2] += acceleration2 * dt ** 3 / 2; p[i + 2][i] = p[i][i + 2];
        p[i + 2][i + 2] += acceleration2 * dt * dt;
      }
    }
  }
  function updatePassiveTrack(fit, r, c) {
    const dt = r.epoch - fit.epoch, p = fit.covariance, w = passiveRecursiveScratch;
    if (dt < 0 || dt > PASSIVE_CROSS_FIX.windowSeconds) return false;
    const acceleration2 = PASSIVE_RESOLUTION.acceleration ** 2;
    propagatePassiveTrack(fit, r.epoch);
    let delay = 0;
    if (c.signalPropagation !== "instant-v1") for (let i = 0; i < 4; i++)
      delay = Math.hypot(fit.x - fit.vx * delay - r.receiverX, fit.y - fit.vy * delay - r.receiverY) / c.c;
    const dx = fit.x - fit.vx * delay - r.receiverX, dy = fit.y - fit.vy * delay - r.receiverY;
    const range = Math.hypot(dx, dy);
    if (!(range > 0)) return false;
    const nx = -dy / range, ny = dx / range, h = w.h, ph = w.ph;
    h[0] = nx; h[1] = ny; h[2] = -delay * nx; h[3] = -delay * ny;
    let variance = (range * r.bearingSigma) ** 2 + acceleration2 * delay ** 4 / 4;
    for (let i = 0; i < 4; i++) {
      ph[i] = 0;
      for (let j = 0; j < 4; j++) ph[i] += p[i][j] * h[j];
      variance += h[i] * ph[i];
    }
    const innovation = wrapAngle(r.bearing - Math.atan2(dy, dx)) * range;
    if (!(variance > 0) || innovation * innovation > PASSIVE_RESOLUTION.innovationChi2 * variance) return false;
    fit.x += ph[0] * innovation / variance; fit.y += ph[1] * innovation / variance;
    fit.vx += ph[2] * innovation / variance; fit.vy += ph[3] * innovation / variance;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) p[i][j] -= ph[i] * ph[j] / variance;
    return Math.hypot(fit.vx, fit.vy) <= (c.maxSpeed || DEFAULTS.maxSpeed) * 1.5;
  }
  function rebindPassiveGroup(group, byId) {
    for (let i = 0; i < group.contacts.length; i++) {
      const current = byId.get(group.contacts[i]?.id);
      if (current && current !== group.contacts[i]) group.contacts[i] = current;
    }
  }
  function passiveResolvedGroups(nodes, at, c, cache, owned, contacts) {
    if (!cache) return passiveBatchGroups(nodes, at, c, cache);
    const byContact = new Map(nodes.map(n => [n.contact, n])), byId = new Map(contacts.map(q => [q.id, q]));
    const memberNode = q => byContact.get(q) || { contact: q, rays: passiveRays(q._passiveRays || [], at) };
    const publish = groups => owned ? groups : groups.map(({ centroid, ...g }) => ({ ...g,
      contacts: g.contacts.slice(), rays: g.rays.slice(), fit: g.fit ?
        { ...g.fit, covariance: g.fit.covariance.map(row => row.slice()) } : null }));
    const save = () => {
      for (const q of contacts) delete q._passiveEstimator;
      for (const t of cache.tracks) t.group.contacts[0]._passiveEstimator = {
        policy: PASSIVE_RESOLUTION.policy, settings: cache.policy, members: t.group.contacts.map(q => q.id),
        lastIds: t.last.map(r => r.observationId), lastEpochs: t.last.map(r => r.epoch),
        centroid: t.centroid, fit: t.group.fit, sources: t.sources, layers: t.layers, merges: t.merges,
        suspect: !!t.suspect, heldPrior: t.heldPrior, heldRays: t.suspect ? t.group.rays : undefined,
        revalidateAt: cache.schedule.next };
    };
    if (!cache.schedule) {
      const owner = contacts.find(q => q._passiveSchedule?.policy === PASSIVE_RESOLUTION.policy &&
        passiveFitFields.every((field, i) => Object.is(c[field], q._passiveSchedule.settings[i])));
      if (owner) {
        const s = owner._passiveSchedule;
        cache.schedule = { ...s, owner, waiting: s.waiting.map(({ members, ...g }) => ({
          ...g, contacts: members.map(id => byId.get(id)), rays: [] })) };
      }
    }
    if (!cache.tracks) {
      cache.tracks = [];
      for (const q of contacts) {
        const s = q._passiveEstimator;
        if (!s || s.policy !== PASSIVE_RESOLUTION.policy ||
            passiveFitFields.some((field, i) => !Object.is(c[field], s.settings[i]))) continue;
        const members = s.members.map(id => byId.get(id)).map(q => q && memberNode(q));
        if (members.some(n => !n)) continue;
        // Expired assimilation watermarks still fence old reports; they are not current ray geometry.
        const last = members.map((n, i) => n.rays.find(r => r.observationId === s.lastIds[i] && r.epoch === s.lastEpochs[i]) ||
          (at - s.lastEpochs[i] > PASSIVE_CROSS_FIX.windowSeconds ?
            { observationId: s.lastIds[i], epoch: s.lastEpochs[i] } : null));
        if (last.some(r => !r)) continue;
        cache.tracks.push({ centroid: s.centroid, sources: s.sources, layers: s.layers, merges: s.merges, last,
          suspect: s.suspect, heldPrior: s.heldPrior,
          group: { contacts: members.map(n => n.contact),
            rays: s.heldRays || members.flatMap((n, i) => n.rays.filter(r => evidenceOrder(r, last[i]) <= 0)).sort(evidenceOrder),
            suspect: !!s.suspect,
            fit: s.fit, status: s.fit.status || "localized", sources: members.length, extentSigma: s.fit.extentSigma,
            alternatives: 1, alternativesExact: true } });
      }
    }
    // Frozen picture publications replace records, while native pictures edit the same records.
    for (const track of cache.tracks) rebindPassiveGroup(track.group, byId);
    if (cache.schedule) {
      for (const group of cache.schedule.waiting) rebindPassiveGroup(group, byId);
      cache.schedule.owner = byId.get(cache.schedule.owner?.id) || cache.schedule.owner;
    }
    const globalSearch = (recovering = false) => {
      const period = PASSIVE_RESOLUTION.revalidationSeconds;
      // Account for native grid roundoff without moving physical event epochs.
      const next = (Math.floor((at + 1e-6) / period) + 1) * period;
      const cycle = next / period - 1;
      const recoveryCycle = recovering ? cycle : cache.schedule?.recoveryCycle ?? -1;
      const previous = cache.tracks;
      const batch = passiveBatchGroups(nodes, at, c, cache);
      cache.tracks = batch.filter(g => g.status === "localized" && g.centroid).map(group => ({
        group, centroid: group.centroid, sources: group.contacts.map(q => q.sourceId),
        layers: group.contacts.map(q => q.layer), merges: group.contacts.map(q => q.mergedFrom?.length || 0),
        last: group.contacts.map(q => byContact.get(q).rays.at(-1)) }));
      const localized = new Set(cache.tracks.map(t => t.layers[0] ?? 0));
      const lost = previous.some(t => t.group.status === "localized" &&
        !localized.has(t.layers[0] ?? 0));
      let recovery = null;
      cache.recoveryEvidence = null;
      if (lost && recoveryCycle !== cycle) {
        const evidence = new Map();
        for (const n of nodes) for (const r of n.rays) {
          if (!evidence.has(r.sourceId)) evidence.set(r.sourceId, new Set());
          evidence.get(r.sourceId).add(r.observationId);
        }
        cache.recoveryEvidence = evidence;
        recovery = { at, evidence: [...evidence].map(([source, ids]) => [source, [...ids]]) };
      }
      const waiting = batch.filter(g => g.status !== "localized");
      if (cache.schedule?.owner) delete cache.schedule.owner._passiveSchedule;
      const owner = nodes[0]?.contact || contacts[0];
      const known = nodes.map(n => ({ id: n.contact.id, sourceId: n.sourceId, layer: n.layer, merges: n.merges }));
      cache.schedule = { owner, next, at, known, waiting, recovery, recoveryCycle };
      for (const n of nodes) n.contact._passiveSeen = { sourceId: n.sourceId, layer: n.layer, merges: n.merges };
      if (owner) owner._passiveSchedule = { policy: PASSIVE_RESOLUTION.policy, settings: cache.policy, next, at, known,
        recovery, recoveryCycle,
        waiting: waiting.map(g => ({ members: g.contacts.map(q => q.id), status: g.status,
          alternatives: g.alternatives, alternativesExact: g.alternativesExact,
          sources: g.sources, extentSigma: g.extentSigma, fit: g.fit })) };
      save();
      return publish(batch);
    };
    if (!cache.schedule || at < cache.schedule.at) return globalSearch();
    if (at + 1e-6 >= cache.schedule.next) return globalSearch();
    if (cache.schedule.recovery) {
      const evidence = cache.recoveryEvidence ||= new Map(
        cache.schedule.recovery.evidence.map(([source, ids]) => [source, new Set(ids)]));
      if (nodes.some(n => n.rays.some(r => !evidence.get(r.sourceId)?.has(r.observationId))))
        return globalSearch(true);
    }
    if (nodes.some(n => !n.contact._passiveSeen)) return globalSearch();
    if (nodes.some(n => {
      const seen = n.contact._passiveSeen;
      return n.sourceId !== seen.sourceId || n.layer !== seen.layer || n.merges !== seen.merges;
    }) || cache.schedule.known.some(old => {
      const q = byId.get(old.id);
      return !q || q.sourceId !== old.sourceId || q.layer !== old.layer || q.mergedInto ||
        (q.mergedFrom?.length || 0) !== old.merges;
    })) return globalSearch();
    let expiredTracks = false;
    for (const t of cache.tracks) {
      const members = t.group.contacts.map(memberNode), added = [];
      for (let i = 0; i < members.length; i++)
        for (const r of members[i].rays) if (evidenceOrder(r, t.last[i]) > 0) added.push(r);
      added.sort(evidenceOrder);
      if (!t.suspect && added.length) {
        const candidate = { ...t.centroid, covariance: t.centroid.covariance.map(row => row.slice()) };
        for (const r of added) if (!updatePassiveTrack(candidate, r, c)) {
          t.suspect = true;
          t.heldPrior = { ...t.group.fit, covariance: t.group.fit.covariance.map(row => row.slice()) };
          break;
        }
        if (!t.suspect) t.centroid = candidate;
      }
      if (t.suspect) {
        const fit = { ...t.heldPrior, covariance: t.heldPrior.covariance.map(row => row.slice()) };
        propagatePassiveTrack(fit, at);
        fit.positionSigma = axisSigma(fit.covariance); fit.velocitySigma = axisSigma(fit.covariance, 2);
        t.group = { ...t.group, fit, suspect: true, pendingRays: added.length };
        continue;
      }
      if (added.length || t.group.rays.length !== t.group.fit.rays ||
          at - t.group.rays[0].epoch > PASSIVE_CROSS_FIX.windowSeconds) {
        const rays = mergePassiveRays(t.group.rays.filter(r => at - r.epoch <= PASSIVE_CROSS_FIX.windowSeconds), added);
        if (!rays.length) {
          t.group.rays = rays;
          expiredTracks = true;
          continue;
        }
        const activeMembers = members.filter(n => n.rays.length);
        const centroid = t.centroid, span = rays.at(-1).epoch - rays[0].epoch;
        const fit = { ...centroid, covariance: centroid.covariance.map(row => row.slice()),
          rays: rays.length, origins: activeMembers.length, positionSigma: axisSigma(centroid.covariance),
          velocitySigma: axisSigma(centroid.covariance, 2) };
        for (let i = 0; i < 4; i++) fit.covariance[i][i] += (i < 2 ?
          PASSIVE_RESOLUTION.acceleration * span ** 2 / 8 : PASSIVE_RESOLUTION.acceleration * span / 2) ** 2;
        fit.velocitySigma = axisSigma(fit.covariance, 2);
        fit.status = passiveFormationFit(activeMembers, fit);
        t.group = { ...t.group, centroid, rays, fit, status: fit.status, extentSigma: fit.extentSigma };
        t.last = members.map((n, i) => n.rays.at(-1) || t.last[i]);
      }
    }
    if (expiredTracks) cache.tracks = cache.tracks.filter(t => t.group.rays.length);
    cache.resolvedFits = 0;
    const waiting = cache.schedule.waiting.map(g => ({ ...g,
      rays: g.contacts.flatMap(q => memberNode(q).rays).sort(evidenceOrder) }));
    save();
    return publish([...cache.tracks.map(t => t.group), ...waiting]);
  }
  function passiveBatchGroups(nodes, at, c, cache) {
    const count = nodes.length;
    const bx = new Float64Array(count), by = new Float64Array(count), bearing = new Float64Array(count);
    const sigma = new Float64Array(count), sourceOf = new Int32Array(count);
    const sources = [], sourceIndex = new Map(), spectra = new Array(count), summaries = new Array(count);
    for (let i = 0; i < count; i++) {
      const q = nodes[i].contact, r = nodes[i].rays.at(-1), dt = at - r.epoch;
      const key = `${q.layer ?? 0}\n${q.sourceId}`;
      if (!sourceIndex.has(key)) { sourceIndex.set(key, sources.length); sources.push({ layer: q.layer ?? 0, nodes: [], x: 0, y: 0, epoch: -Infinity }); }
      const s = sourceOf[i] = sourceIndex.get(key), source = sources[s];
      bx[i] = r.receiverX + (Number.isFinite(r.receiverVx) ? r.receiverVx * dt : 0);
      by[i] = r.receiverY + (Number.isFinite(r.receiverVy) ? r.receiverVy * dt : 0);
      bearing[i] = wrapAngle(r.bearing + (Number.isFinite(q.bearingRate) ? q.bearingRate * dt : 0));
      sigma[i] = r.bearingSigma * Math.hypot(1, PASSIVE_RESOLUTION.rateSigmaPerSecond * dt);
      spectra[i] = passiveSpectrumShares(r.spectrum);
      summaries[i] = nodes[i].entry ? (nodes[i].entry.linear ||= passiveLinearSummary(nodes[i].rays)) : passiveLinearSummary(nodes[i].rays);
      source.nodes.push(i);
      if (r.epoch > source.epoch) { source.epoch = r.epoch; source.x = bx[i]; source.y = by[i]; }
    }
    for (const source of sources) source.nodes.sort((a, b) => bearing[a] - bearing[b]);
    const work = passivePictureWork(nodes), retained = cache ? new Map() : null;
    const compareMembers = (a, b) => {
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        if (a[i] !== b[i]) return decimalOrder(a[i], b[i]);
      }
      return a.length - b.length;
    };
    let fits = 0;
    const fitNodes = members => {
      members.sort((a, b) => a - b);
      let hash = 0;
      for (const i of members) hash = Math.imul(hash ^ i + 1, 16777619);
      for (let p = work.heads.get(hash) ?? -1; p >= 0; p = work.next[p]) {
        const old = work.members[p];
        if (old.length === members.length && old.every((m, i) => m === members[i])) return work.valid[p] ? p : -1;
      }
      const slot = work.members.length, offset = slot * PASSIVE_FIT_STRIDE;
      if (offset + PASSIVE_FIT_STRIDE > work.fits.length) {
        const grown = new Float64Array(work.fits.length * 2); grown.set(work.fits); work.fits = grown;
      }
      work.next[slot] = work.heads.get(hash) ?? -1; work.heads.set(hash, slot); work.members.push(members);
      const reusable = members.every(i => nodes[i].entry), first = nodes[members[0]].contact;
      const oldSlots = cache?.joint?.retained.get(first), prior = cache?.joint;
      let old = -1;
      if (reusable && oldSlots) for (const p of oldSlots) {
        const previous = prior.members[p];
        if (previous.length === members.length &&
          members.every((m, i) => nodes[m].entry === prior.nodeEntries[previous[i]])) { old = p; break; }
      }
      let valid;
      if (old >= 0) {
        valid = prior.valid[old];
        if (valid) work.fits.set(prior.fits.subarray(old * PASSIVE_FIT_STRIDE, (old + 1) * PASSIVE_FIT_STRIDE), offset);
      } else {
        const length = orderPassiveIndices(work, members);
        valid = fitPassiveRays(null, c, work.data, work.indices, work.fits, offset, length); fits++;
        const chi = valid ? work.fits[offset + 9] * length : Infinity;
        valid = valid && chi <= chiSquare99(length - 4);
        if (valid) {
          work.fits[offset + 11] = passiveNumericBaseline(work, length);
          work.ordered[slot] = work.indices.slice(0, length);
        }
      }
      work.valid[slot] = !!valid;
      if (retained && reusable) {
        if (!retained.has(first)) retained.set(first, []);
        retained.get(first).push(slot);
      }
      return valid ? slot : -1;
    };
    const quality = slot => {
      const row = slot * PASSIVE_FIT_STRIDE;
      return work.fits[row + 9] * work.fits[row + 7] / (work.fits[row + 7] - 4);
    };
    const fitOf = slot => {
      const row = slot * PASSIVE_FIT_STRIDE, fit = passiveFitObject(work.fits, row);
      fit.baseline = work.fits[row + 11];
      fit.status = fit.positionSigma * 3 < fit.nearestRange && fit.baseline > 0 ? "localized" : "poor-geometry";
      delete fit.nearestRange;
      return fit;
    };
    // Nearest node of one source within a bearing gate (nodes are ≥ k·σ apart).
    const nearest = (source, x, y, positionSigma, used) => {
      const list = source.nodes;
      if (!list.length) return -1;
      const beta = Math.atan2(y - source.y, x - source.x), range = Math.hypot(x - source.x, y - source.y);
      let lo = 0, hi = list.length;
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (bearing[list[mid]] < beta) lo = mid + 1; else hi = mid; }
      let best = -1, distance = Infinity;
      for (const index of [lo % list.length, (lo + list.length - 1) % list.length]) {
        const i = list[index], d = Math.abs(wrapAngle(bearing[i] - beta));
        if (used?.[i] || d > 3 * Math.hypot(sigma[i], positionSigma / Math.max(1, range))) continue;
        if (d < distance) { distance = d; best = i; }
      }
      return best;
    };
    const intersect = (i, j) => {
      const ux = Math.cos(bearing[i]), uy = Math.sin(bearing[i]), vx = Math.cos(bearing[j]), vy = Math.sin(bearing[j]);
      const cross = ux * vy - uy * vx, dx = bx[j] - bx[i], dy = by[j] - by[i];
      if (Math.abs(cross) < 1e-9) return null;
      const ti = (dx * vy - dy * vx) / cross, tj = (dx * uy - dy * ux) / cross;
      if (!(ti > 0 && tj > 0)) return null;
      const positionSigma = Math.hypot(ti * sigma[i], tj * sigma[j]) / Math.abs(cross);
      return positionSigma < .5 * Math.min(ti, tj) ? { x: bx[i] + ti * ux, y: by[i] + ti * uy, positionSigma } : null;
    };
    const compatible = (i, j) => sourceOf[i] !== sourceOf[j] && sources[sourceOf[i]].layer === sources[sourceOf[j]].layer &&
      passiveSpectrumCompatible(spectra[i], spectra[j]);
    const candidates = new Set(), covered = new Uint8Array(count);
    const seedMembers = (i, j, seed) => {
      const members = [i, j];
      for (let s = 0; s < sources.length; s++) {
        if (s === sourceOf[i] || s === sourceOf[j] || sources[s].layer !== sources[sourceOf[i]].layer) continue;
        const k = nearest(sources[s], seed.x, seed.y, seed.positionSigma);
        if (k >= 0 && members.every(m => compatible(m, k))) members.push(k);
      }
      return members;
    };
    const seedCandidate = (i, j, seed = null, members = null) => {
      if (!compatible(i, j)) return;
      seed ||= intersect(i, j);
      if (!seed) return;
      members ||= seedMembers(i, j, seed);
      if (members.length < 3) return;
      const slot = fitNodes(members);
      if (slot < 0) return;
      candidates.add(slot);
      for (const m of members) covered[m] = 1;
    };
    {
      // Range comes from the delivered centroid crossing, never opposing truth.
      for (const source of sources) {
        let x = 0, y = 0;
        for (const i of source.nodes) {
          const summary = summaries[i], b = summary[1] + summary[2] * (at - summary[0]);
          x += Math.cos(b); y += Math.sin(b);
        }
        source.bearing = Math.atan2(y, x);
      }
      const sourcePairs = [];
      for (let a = 0; a < sources.length; a++) for (let b = a + 1; b < sources.length; b++) {
        const p = sources[a], q = sources[b];
        if (p.layer !== q.layer) continue;
        const dx = q.x - p.x, dy = q.y - p.y, baseline = Math.hypot(dx, dy);
        const ux = Math.cos(p.bearing), uy = Math.sin(p.bearing), vx = Math.cos(q.bearing), vy = Math.sin(q.bearing);
        const cross = ux * vy - uy * vx;
        const ra = (dx * vy - dy * vx) / cross, rb = (dx * uy - dy * ux) / cross;
        const geometry = ra > 0 && rb > 0 ? baseline / Math.max(ra, rb, 1) : 0;
        sourcePairs.push({ a, b, dx, dy, baseline, geometry });
      }
      sourcePairs.sort((a, b) => b.geometry - a.geometry || b.baseline - a.baseline || a.a - b.a || a.b - b.b);
      const selected = new Set(), layers = new Set();
      for (const pair of sourcePairs) {
        const layer = sources[pair.a].layer;
        if (layers.has(layer)) continue;
        layers.add(layer); selected.add(pair);
        let orthogonal = null, score = 0;
        for (const other of sourcePairs) {
          if (sources[other.a].layer !== layer || !pair.baseline || !other.baseline) continue;
          const angle = Math.abs(pair.dx * other.dy - pair.dy * other.dx) / (pair.baseline * other.baseline);
          if (angle >= Math.SQRT1_2 && (!orthogonal || other.geometry * angle > score)) {
            orthogonal = other; score = other.geometry * angle;
          }
        }
        if (orthogonal) selected.add(orthogonal);
      }
      for (const pair of selected) for (const i of sources[pair.a].nodes)
        for (const j of sources[pair.b].nodes) seedCandidate(Math.min(i, j), Math.max(i, j));
      // Only uncovered nodes justify another baseline. Linear bearing/rate
      // summaries rank those fallback trials; they never reject a joint fit.
      const rank = (members, seed) => {
        let score = 0, xx = 0, xy = 0, yy = 0, rhsX = 0, rhsY = 0;
        for (const k of members) {
          const s = summaries[k], dt = at - s[0], dx = seed.x - bx[k], dy = seed.y - by[k], range = Math.hypot(dx, dy);
          if (!(range > 0)) return Infinity;
          const beta = Math.atan2(dy, dx), nx = -dy / range, ny = dx / range, ray = nodes[k].rays.at(-1);
          const variance = s[3] ** 2 + dt * dt * s[4] ** 2 + sigma[k] ** 2 + (seed.positionSigma / range) ** 2;
          score += wrapAngle(beta - s[1] - s[2] * dt) ** 2 / variance;
          const rateVariance = (s[4] * range) ** 2 + (PASSIVE_RESOLUTION.acceleration * PASSIVE_CROSS_FIX.windowSeconds) ** 2;
          const rate = range * s[2] + nx * (ray.receiverVx || 0) + ny * (ray.receiverVy || 0), weight = 1 / rateVariance;
          xx += nx * nx * weight; xy += nx * ny * weight; yy += ny * ny * weight;
          rhsX += nx * rate * weight; rhsY += ny * rate * weight;
        }
        const det = xx * yy - xy * xy;
        if (!(det > 0)) return score;
        const vx = (yy * rhsX - xy * rhsY) / det, vy = (xx * rhsY - xy * rhsX) / det;
        for (const k of members) {
          const s = summaries[k], dx = seed.x - bx[k], dy = seed.y - by[k], range = Math.hypot(dx, dy), ray = nodes[k].rays.at(-1);
          const rate = (-dy * (vx - (ray.receiverVx || 0)) + dx * (vy - (ray.receiverVy || 0))) / (range * range);
          score += (rate - s[2]) ** 2 / (s[4] ** 2 + (PASSIVE_RESOLUTION.acceleration * PASSIVE_CROSS_FIX.windowSeconds / range) ** 2);
        }
        return score;
      };
      for (const pair of sourcePairs) {
        if (selected.has(pair)) continue;
        const trials = [];
        for (const i of sources[pair.a].nodes) for (const j of sources[pair.b].nodes) {
          if (covered[i] && covered[j] || !compatible(i, j)) continue;
          const seed = intersect(i, j);
          if (seed) {
            const members = seedMembers(Math.min(i, j), Math.max(i, j), seed);
            if (members.length < 3) continue;
            trials.push([i, j, rank(members, seed), seed, members]);
          }
        }
        trials.sort((a, b) => a[2] - b[2] || a[0] - b[0] || a[1] - b[1]);
        for (const [i, j, , seed, members] of trials) if (!covered[i] || !covered[j])
          seedCandidate(Math.min(i, j), Math.max(i, j), seed, members);
      }
    }
    // 3. Greedy exclusive assignment (most sources, best χ²/dof), then extension.
    const passing = [...candidates].sort((a, b) => work.members[b].length - work.members[a].length ||
      quality(a) - quality(b) || compareMembers(work.members[a], work.members[b]));
    const used = new Uint8Array(count), accepted = [];
    for (const candidate of passing) {
      if (work.members[candidate].some(i => used[i])) continue;
      for (const i of work.members[candidate]) used[i] = 1;
      accepted.push(candidate);
    }
    for (let h = 0; h < accepted.length; h++) {
      let hypothesis = accepted[h];
      const have = new Set(work.members[hypothesis].map(i => sourceOf[i]));
      for (let s = 0; s < sources.length; s++) {
        if (have.has(s) || sources[s].layer !== sources[sourceOf[work.members[hypothesis][0]]].layer) continue;
        const row = hypothesis * PASSIVE_FIT_STRIDE, dt = at - work.fits[row + 4];
        const k = nearest(sources[s], work.fits[row] + work.fits[row + 2] * dt,
          work.fits[row + 1] + work.fits[row + 3] * dt, work.fits[row + 5], used);
        if (k < 0 || !work.members[hypothesis].every(m => compatible(m, k))) continue;
        const extended = fitNodes([...work.members[hypothesis], k]);
        if (extended < 0) continue;
        used[k] = 1; have.add(s); hypothesis = accepted[h] = extended;
      }
    }
    // Two-source hypotheses: only mutually unique pairs among unassigned nodes.
    const partners = new Map(), pairs = new Map();
    for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) {
      if (used[i] || used[j] || !compatible(i, j) || !intersect(i, j)) continue;
      const pair = fitNodes([i, j]);
      if (pair < 0) continue;
      pairs.set(i * count + j, pair);
      for (const [a, b] of [[i, j], [j, i]]) {
        if (!partners.has(a)) partners.set(a, []);
        partners.get(a).push(b);
      }
    }
    const result = [];
    const publish = (hypothesis, status, alternatives, ambiguousMembers = null) => {
      const members = ambiguousMembers || work.members[hypothesis], fit = ambiguousMembers ? null : fitOf(hypothesis);
      let ordered = ambiguousMembers ? null : work.ordered[hypothesis];
      if (!ordered) {
        const length = orderPassiveIndices(work, members);
        ordered = work.indices.slice(0, length);
        if (!ambiguousMembers) work.ordered[hypothesis] = ordered;
      }
      const rays = new Array(ordered.length);
      for (let i = 0; i < ordered.length; i++) rays[i] = work.refs[ordered[i]];
      const contacts = members.map(i => nodes[i].contact);
      const centroid = fit && status === "localized" ? { ...fit, covariance: fit.covariance.map(row => row.slice()) } : null;
      if (centroid) status = passiveFormationFit(members.map(i => nodes[i]), fit);
      result.push({ contacts, rays, status, alternatives, alternativesExact: true,
        sources: members.length, extentSigma: status === "localized" ? fit.extentSigma : null,
        fit: status === "ambiguous" ? null : fit, centroid });
    };
    // A rival matters only when it places the emitter materially elsewhere: outside
    // both hypotheses' combined 3σ uncertainty, the published contact would mislead.
    const material = (a, b) => {
      const p = a * PASSIVE_FIT_STRIDE, q = b * PASSIVE_FIT_STRIDE, f = work.fits, dt = f[q + 4] - f[p + 4];
      const dx = f[p] + f[p + 2] * dt - f[q], dy = f[p + 1] + f[p + 3] * dt - f[q + 1];
      const xx = f[p + 12] + f[q + 12], xy = f[p + 13] + f[q + 13], yy = f[p + 17] + f[q + 17], det = xx * yy - xy * xy;
      return !(det > 0) || (yy * dx * dx - 2 * xy * dx * dy + xx * dy * dy) / det > PASSIVE_RESOLUTION.rivalDistance2;
    };
    for (const hypothesis of accepted) {
      const rivals = passing.filter(q => q !== hypothesis && !accepted.includes(q) &&
        work.members[q].length === work.members[hypothesis].length && work.members[q].some(i => work.members[hypothesis].includes(i)) &&
        quality(q) <= quality(hypothesis) + 1 && material(hypothesis, q)).length;
      const row = hypothesis * PASSIVE_FIT_STRIDE;
      publish(hypothesis, rivals ? "ambiguous" : work.fits[row + 5] * 3 < work.fits[row + 10] && work.fits[row + 11] > 0 ?
        "localized" : "poor-geometry", rivals + 1);
    }
    const reported = [];
    for (const [i, list] of [...partners].sort((a, b) => a[0] - b[0])) {
      const j = list[0];
      if (list.length === 1 && partners.get(j).length === 1) {
        if (i < j) {
          const pair = pairs.get(i * count + j);
          const row = pair * PASSIVE_FIT_STRIDE;
          publish(pair, work.fits[row + 5] * 3 < work.fits[row + 10] && work.fits[row + 11] > 0 ? "localized" : "poor-geometry", 1);
        }
        continue;
      }
      const members = [i, ...list].sort((a, b) => a - b);
      if (reported.some(old => old.length === members.length && old.every((m, i) => m === members[i]))) continue;
      reported.push(members);
      publish(-1, "ambiguous", Math.max(list.length, ...list.map(j => partners.get(j).length)), members);
    }
    if (cache) {
      cache.joint = { retained, fits: work.fits, valid: work.valid,
        members: work.members, nodeEntries: nodes.map(n => n.entry) };
      cache.resolvedFits = fits;
    }
    return result;
  }
  function passiveFormationFit(nodes, fit) {
    const members = nodes.map((_, i) => i);
    const extentOf = (members, fit) => {
      const rows = [];
      for (const i of members) {
        let spread = 0, noise = 0, n = 0, rx = 0, ry = 0, b = 0;
        for (const r of nodes[i].rays) {
          const s = Number.isFinite(r.angularSpread) ? r.angularSpread : 0;
          spread += s * s; noise += Math.max(0, r.bearingSigma ** 2 - s * s); n++;
          rx = r.receiverX; ry = r.receiverY; b = r.bearing;
        }
        const range = Math.hypot(fit.x - rx, fit.y - ry);
        rows.push({ nx: -Math.sin(b), ny: Math.cos(b), w: range ** 2 * Math.max(0, (spread - noise / 2) / n) });
      }
      let sxx = 0, sxy = 0, syy = 0;
      if (rows.length >= 3) {
        const a = matrix(3, () => 0), v = [0, 0, 0];
        for (const { nx, ny, w } of rows) {
          const row = [nx * nx, 2 * nx * ny, ny * ny];
          for (let p = 0; p < 3; p++) { v[p] += row[p] * w; for (let q = 0; q < 3; q++) a[p][q] += row[p] * row[q]; }
        }
        const det = a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) +
          a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
        const solution = det > .01 * ((a[0][0] + a[1][1] + a[2][2]) / 3) ** 3 ? solveBearingNormal(a, v) : null;
        if (solution?.every(Number.isFinite)) {
          [sxx, sxy, syy] = solution;
          // Project to positive semidefinite.
          const mean = (sxx + syy) / 2, radius = Math.hypot((sxx - syy) / 2, sxy);
          const l1 = Math.max(0, mean + radius), l2 = Math.max(0, mean - radius), angle = .5 * Math.atan2(2 * sxy, sxx - syy);
          const cs = Math.cos(angle), sn = Math.sin(angle);
          sxx = l1 * cs * cs + l2 * sn * sn; syy = l1 * sn * sn + l2 * cs * cs; sxy = (l1 - l2) * cs * sn;
          return { sxx, sxy, syy };
        }
      }
      const isotropic = Math.max(0, ...rows.map(r => r.w));
      return { sxx: isotropic, sxy: 0, syy: isotropic };
    };
    // Pooled tracks from different receivers need not partition a formation alike:
    // each member's centroid bearing may sit anywhere within the formation's observed
    // extent (and within its own resolution footprint when member resolutions differ
    // materially). Propagate that per-member systematic bearing bias through the fit's
    // information matrix (a consider covariance): with closely spaced receivers a few
    // kilometres of partition offset moves the crossing hundreds of kilometres in depth.
    const partitionCovariance = (members, fit) => {
      const acceleration = PASSIVE_RESOLUTION.acceleration;
      const info = matrix(4, () => 0), gains = [], row = [0, 0, 0, 0];
      let extent = 0, fine = Infinity, coarse = 0;
      for (const i of members) {
        const gain = [0, 0, 0, 0], rays = nodes[i].rays, last = rays.at(-1);
        let spread = 0;
        for (const r of rays) {
          const t = r.epoch - fit.epoch, dx = fit.x + fit.vx * t - r.receiverX, dy = fit.y + fit.vy * t - r.receiverY;
          const range = Math.sqrt(dx * dx + dy * dy), nx = -Math.sin(r.bearing), ny = Math.cos(r.bearing);
          const variance = (range * r.bearingSigma) ** 2 + (.5 * acceleration * t * t) ** 2;
          row[0] = nx; row[1] = ny; row[2] = nx * t; row[3] = ny * t;
          for (let p = 0; p < 4; p++) {
            gain[p] += row[p] * range / variance;
            for (let q = 0; q < 4; q++) info[p][q] += row[p] * row[q] / variance;
          }
          spread += (range * (r.angularSpread || 0)) ** 2;
        }
        extent = Math.max(extent, Math.sqrt(spread / rays.length));
        const resolution = last.angularResolution || 0, range = Math.hypot(fit.x - last.receiverX, fit.y - last.receiverY);
        fine = Math.min(fine, range * resolution); coarse = Math.max(coarse, range * resolution);
        gains.push({ gain, range, resolution });
      }
      const inverse = inverseBearingNormal(info);
      let sxx = 0, sxy = 0, syy = 0;
      if (!inverse) return null;
      const mixed = coarse > PASSIVE_RESOLUTION.footprintRatio * fine;
      for (const { gain, range, resolution } of gains) {
        const bias = (extent / range) ** 2 + (mixed ? (resolution / 2) ** 2 : 0);
        let bx = 0, by = 0;
        for (let q = 0; q < 4; q++) { bx += inverse[0][q] * gain[q]; by += inverse[1][q] * gain[q]; }
        sxx += bias * bx * bx; sxy += bias * bx * by; syy += bias * by * by;
      }
      return { sxx, sxy, syy };
    };
    let status = "localized";
    fit.nearestRange = Math.min(...members.map(i => {
      const r = nodes[i].rays.at(-1), t = r.epoch - fit.epoch;
      return Math.hypot(fit.x + fit.vx * t - r.receiverX, fit.y + fit.vy * t - r.receiverY);
    }));
    const extent = extentOf(members, fit);
    fit.covariance[0][0] += extent.sxx; fit.covariance[1][1] += extent.syy;
    fit.covariance[0][1] += extent.sxy; fit.covariance[1][0] += extent.sxy;
    const partition = partitionCovariance(members, fit);
    if (partition) {
      fit.covariance[0][0] += partition.sxx; fit.covariance[1][1] += partition.syy;
      fit.covariance[0][1] += partition.sxy; fit.covariance[1][0] += partition.sxy;
    }
    fit.positionSigma = axisSigma(fit.covariance);
    fit.extentSigma = axisSigma([[extent.sxx, extent.sxy], [extent.sxy, extent.syy]]) * (extent.sxx + extent.syy > 0 ? 1 : 0);
    // An uncertainty reaching back to the receivers is not a localization.
    if (!partition || fit.positionSigma * 3 >= fit.nearestRange) status = fit.status = "poor-geometry";
    return status;
  }
  const propagationWork = {
    a: matrix(4, () => 0), aa: matrix(4, () => 0), f: matrix(4, () => 0),
    left: matrix(4, () => 0), covariance: matrix(4, () => 0),
    stages: Array.from({ length: 4 }, () => new Float64Array(4)),
  };
  function trackScratch() {
    return { x: 0, y: 0, vx: 0, vy: 0, epoch: 0, positionSigma: 0, velocitySigma: 0,
      covariance: matrix(4, () => 0) };
  }
  function propagateTrackInto(track, epoch, out, mu = 0, accelerationNoise = 0.025, mode = "gravity") {
    if (epoch < track.epoch - 1e-9) throw new Error("Track propagation requires chronological epochs; replay old evidence first.");
    let left = Math.max(0, epoch - track.epoch);
    const p = track.covariance, z = out.covariance, w = propagationWork;
    let x = track.x, y = track.y, vx = track.vx, vy = track.vy;
    // With no gravity the constant-velocity transition and integrated acceleration
    // noise compose exactly. Stale retained hypotheses must not cost O(track age)
    // at every scan (or again whenever a tactical runner is reconstructed).
    if (left > 1e-9 && (mu === 0 || mode !== "gravity")) {
      const h = left, noise = accelerationNoise ** 2;
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) w.covariance[i][j] = p[i][j] +
        (i < 2 ? h * p[i + 2][j] : 0) +
        (j < 2 ? h * p[i][j + 2] : 0) +
        (i < 2 && j < 2 ? h * h * p[i + 2][j + 2] : 0) +
        (i % 2 !== j % 2 ? 0 : noise *
          (i < 2 && j < 2 ? h ** 3 / 3 : i >= 2 && j >= 2 ? h : h * h / 2));
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) z[i][j] = w.covariance[i][j];
      x += vx * h; y += vy * h;
      left = 0;
    } else for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) z[i][j] = p[i][j];
    while (left > 1e-9) {
      const h = Math.min(0.25, left), r = Math.max(1e-6, Math.hypot(x, y));
      const k = mu / r ** 3, rr = r * r, a = w.a;
      a[0][2] = a[1][3] = 1;
      a[2][0] = k * (3 * x * x / rr - 1); a[2][1] = k * 3 * x * y / rr;
      a[3][0] = k * 3 * x * y / rr; a[3][1] = k * (3 * y * y / rr - 1);
      multiplyInto(a, a, w.aa);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++)
        w.f[i][j] = +(i === j) + h * a[i][j] + h * h * w.aa[i][j] / 2;
      multiplyInto(w.f, z, w.left); multiplyInto(w.left, w.f, w.covariance, true);
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) z[i][j] = w.covariance[i][j] +
        (i % 2 !== j % 2 ? 0 : accelerationNoise ** 2 *
          (i < 2 && j < 2 ? h ** 3 / 3 : i >= 2 && j >= 2 ? h : h * h / 2));
      for (let i = 0; i < 4; i++) {
        const previous = w.stages[Math.max(0, i - 1)], scale = i === 0 ? 0 : i === 3 ? h : h / 2;
        const sx = x + previous[0] * scale, sy = y + previous[1] * scale;
        const radius = Math.hypot(sx, sy), g = radius < 1e-9 ? 0 : -mu / (radius * radius * radius);
        w.stages[i][0] = vx + previous[2] * scale; w.stages[i][1] = vy + previous[3] * scale;
        w.stages[i][2] = g * sx; w.stages[i][3] = g * sy;
      }
      const [s0, s1, s2, s3] = w.stages;
      x += h * (s0[0] + 2 * s1[0] + 2 * s2[0] + s3[0]) / 6;
      y += h * (s0[1] + 2 * s1[1] + 2 * s2[1] + s3[1]) / 6;
      vx += h * (s0[2] + 2 * s1[2] + 2 * s2[2] + s3[2]) / 6;
      vy += h * (s0[3] + 2 * s1[3] + 2 * s2[3] + s3[3]) / 6;
      left -= h;
    }
    out.x = x; out.y = y; out.vx = vx; out.vy = vy; out.epoch = epoch;
    out.positionSigma = axisSigma(z); out.velocitySigma = axisSigma(z, 2);
    return out;
  }
  function propagateTrack(track, epoch, mu = 0, accelerationNoise = 0.025, mode = "gravity") {
    return Object.assign({ ...track }, propagateTrackInto(track, epoch, trackScratch(), mu, accelerationNoise, mode));
  }
  const trackUpdateWorkspace = {
    k: Array.from({ length: 4 }, () => [0, 0]),
    ikh: matrix(4, () => 0), left: matrix(4, () => 0), first: matrix(4, () => 0),
    kr: Array.from({ length: 4 }, () => [0, 0]), second: matrix(4, () => 0),
  };
  function multiplyInto(a, b, out, transposed = false) {
    for (let i = 0; i < out.length; i++) for (let j = 0; j < out[i].length; j++) {
      let value = 0;
      for (let k = 0; k < a[i].length; k++) value += a[i][k] * (transposed ? b[j][k] : b[k][j]);
      out[i][j] = value;
    }
  }
  function updateTrack(track, measurement) {
    const p = track.covariance, r = measurement.positionCovariance || [[measurement.positionSigma ** 2, 0], [0, measurement.positionSigma ** 2]];
    const xx = p[0][0] + r[0][0], xy = p[0][1] + r[0][1], yx = p[1][0] + r[1][0], yy = p[1][1] + r[1][1];
    const det = Math.max(1e-20, xx * yy - xy * yx);
    const ixx = yy / det, ixy = -xy / det, iyx = -yx / det, iyy = xx / det;
    const w = trackUpdateWorkspace, k = w.k;
    for (let i = 0; i < 4; i++) {
      k[i][0] = 0 + p[i][0] * ixx + p[i][1] * iyx;
      k[i][1] = 0 + p[i][0] * ixy + p[i][1] * iyy;
    }
    const dx = measurement.x - track.x, dy = measurement.y - track.y;
    const ikh = w.ikh;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) ikh[i][j] = +(i === j) - (j < 2 ? k[i][j] : 0);
    multiplyInto(ikh, p, w.left); multiplyInto(w.left, ikh, w.first, true);
    multiplyInto(k, r, w.kr); multiplyInto(w.kr, k, w.second, true);
    const covariance = matrix(4, (i, j) => w.first[i][j] + w.second[i][j]);
    for (let i = 0; i < 4; i++) for (let j = i; j < 4; j++) {
      const v = (covariance[i][j] + covariance[j][i]) / 2;
      covariance[i][j] = covariance[j][i] = i === j ? Math.max(1e-12, v) : v;
    }
    return { ...track, x: track.x + k[0][0] * dx + k[0][1] * dy, y: track.y + k[1][0] * dx + k[1][1] * dy,
      vx: track.vx + k[2][0] * dx + k[2][1] * dy, vy: track.vy + k[3][0] * dx + k[3][1] * dy, covariance,
      positionSigma: axisSigma(covariance), velocitySigma: axisSigma(covariance, 2) };
  }
  function initialTrack(m, maxSpeed) {
    const r = m.positionCovariance || [[m.positionSigma ** 2, 0], [0, m.positionSigma ** 2]];
    return { x: m.x, y: m.y, vx: 0, vy: 0, epoch: m.epoch,
      covariance: matrix(4, (i, j) => i < 2 && j < 2 ? r[i][j] : i === j ? (maxSpeed / 2) ** 2 : 0) };
  }
  const replayCache = new WeakMap(), replayPrediction = trackScratch();
  function evidenceStates(q, evidence, c) {
    const cached = replayCache.get(q), states = [];
    let s = q._anchor ? { ...q._anchor } : null, prefix = 0;
    if (cached && cached.anchor === q._anchor) {
      while (prefix < evidence.length && evidence[prefix] === cached.evidence[prefix]) {
        s = cached.states[prefix]; states.push(s); prefix++;
      }
    }
    for (let i = prefix; i < evidence.length; i++) {
      const m = evidence[i];
      s = s ? updateTrack(propagateTrackInto(s, m.epoch, replayPrediction,
        c.mu, c.assumedAcceleration, c.trackerMode), m) : initialTrack(m, c.maxSpeed);
      states.push(s);
    }
    return states;
  }
  function estimateTrack(q, m, c) {
    if (q._anchor && m.epoch <= q._anchor.epoch) return { rejected: "anchor" };
    const evidence = insertEvidence(q._evidence || [], m, trackEvidenceOrder);
    const states = evidenceStates(q, evidence, c), latest = evidence.at(-1).epoch;
    let prune = 0, anchor = q._anchor;
    for (let i = 0; i < evidence.length; i++) {
      const s = states[i];
      if (Math.hypot(s.vx, s.vy) > c.maxSpeed + 4 * axisSigma(s.covariance, 2))
        return { rejected: "speed" };
      if (evidence[i].epoch < latest - c.replayLag) { anchor = s; prune++; }
    }
    const retained = prune ? evidence.slice(prune) : evidence;
    replayCache.set(q, { anchor, evidence: retained, states: states.slice(prune) });
    const state = states.at(-1);
    return { state: { ...state, positionSigma: axisSigma(state.covariance), velocitySigma: axisSigma(state.covariance, 2) },
      evidence: retained, anchor };
  }
  function allocateContactId(receiverId, counters) {
    return `contact-${encodeURIComponent(receiverId)}-${++counters.contacts}`;
  }
  function neighborReachRejection(neighbors, measurement, maxSpeed) {
    let lo = 0, hi = neighbors.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (neighbors[mid].epoch < measurement.epoch) lo = mid + 1; else hi = mid; }
    const after = neighbors[lo];
    hi = neighbors.length;
    while (lo < hi) { const mid = (lo + hi) >>> 1; if (neighbors[mid].epoch <= measurement.epoch) lo = mid + 1; else hi = mid; }
    const before = neighbors[lo - 1]?.epoch <= measurement.epoch ? neighbors[lo - 1] : null;
    const r = measurement.positionCovariance, ms = measurement.positionSigma ** 2;
    for (let i = 0; i < 2; i++) {
      const fix = i ? after : before;
      if (!fix || i && fix === before) continue;
      const fr = fix.positionCovariance, fs = fix.positionSigma ** 2;
      const a = (r ? r[0][0] : ms) + (fr ? fr[0][0] : fs);
      const b = (r ? r[0][1] : 0) + (fr ? fr[0][1] : 0);
      const d = (r ? r[1][1] : ms) + (fr ? fr[1][1] : fs);
      const uncertainty = Math.sqrt(Math.max(1e-12, (a + d + Math.hypot(a - d, 2 * b)) / 2));
      const distance = Math.hypot(measurement.x - fix.x, measurement.y - fix.y);
      if (distance > maxSpeed * Math.abs(measurement.epoch - fix.epoch) + 4 * uncertainty)
        return { allowed: false, reason: "outside-speed-bounded-measurement-reach", distance, uncertainty };
    }
    return null;
  }
  function associationGate(contact, measurement, predicted, maxSpeed, propagate = null, sortedEvidence) {
    const evidence = contact._evidence || [];
    const last = evidence.at(-1)?.epoch ?? contact._measurement?.epoch ?? contact.measurementEpoch ?? contact.epoch;
    if (measurement.epoch - last > 180)
      return { allowed: false, reason: "unsupported-hypothesis", lastObservedAt: last };
    if (measurement.scanId && evidence.some(m => m.scanId === measurement.scanId)) return { allowed: false, reason: "scan-already-assigned" };
    const index = sortedEvidence?.ordered ? sortedEvidence : indexEvidence(evidence);
    const neighbors = Array.isArray(sortedEvidence) ? sortedEvidence : index.ordered;
    const reach = neighborReachRejection(neighbors, measurement, maxSpeed);
    if (reach) return reach;
    if (!predicted) {
      let before, after;
      for (const m of neighbors) {
        if (m.epoch <= measurement.epoch) before = m;
        if (!after && m.epoch >= measurement.epoch) after = m;
      }
      return crossSourceGate(contact, measurement, maxSpeed, propagate, undefined, index) ||
        { allowed: true, cost: before || after ? Math.hypot(measurement.x - (before || after).x, measurement.y - (before || after).y) : 0 };
    }
    const { det, innovation } = normalizedInnovation(predicted, measurement);
    if (innovation > 16) return { allowed: false, reason: "innovation-outside-four-sigma-gate", innovation };
    const posterior = updateTrack(predicted, measurement);
    if (Math.hypot(posterior.vx, posterior.vy) > maxSpeed + 4 * axisSigma(posterior.covariance, 2)) {
      return { allowed: false, reason: "posterior-speed-incompatible-with-uncertainty", innovation };
    }
    const rejected = crossSourceGate(contact, measurement, maxSpeed, propagate, innovation, index) ||
      (propagate && replayedSuffixGate(posterior, neighbors, measurement, propagate, innovation));
    if (rejected) return rejected;
    // Innovation alone rewards arbitrarily diffuse old hypotheses: their huge
    // covariance makes almost any new fix look like a perfect match.
    // The scan compares different measurements too: subtracting each one's
    // log(det(R)) would let a noisy return steal a precise return's track.
    return { allowed: true, cost: innovation + Math.log(det), innovation };
  }
  function measurementBoundSigma(m) {
    const p = m.positionCovariance;
    if (!p) return Number.isFinite(m.positionSigma) && m.positionSigma >= 0 ? Math.max(1e-6, m.positionSigma) : Infinity;
    const a = p[0]?.[0], b = p[0]?.[1], d = p[1]?.[1];
    if (![a, b, d].every(Number.isFinite) || p[1]?.[0] !== b || a < 0 || d < 0 || a * d < b * b) return Infinity;
    return axisSigma(p);
  }
  const SPATIAL_CELL = 128, SPATIAL_MAX_CELLS = 64;
  function spatialIndex() { return { cells: new Map(), slow: [], bounds: [] }; }
  function addSpatialReach(index, i, x, y, radius) {
    const padding = 1e-8 + 32 * Number.EPSILON * (Math.abs(x) + Math.abs(y) + Math.abs(radius));
    radius += padding;
    const x0 = Math.floor((x - radius) / SPATIAL_CELL), x1 = Math.floor((x + radius) / SPATIAL_CELL);
    const y0 = Math.floor((y - radius) / SPATIAL_CELL), y1 = Math.floor((y + radius) / SPATIAL_CELL);
    if (![x0, x1, y0, y1].every(Number.isSafeInteger) || radius < 0 ||
      (x1 - x0 + 1) * (y1 - y0 + 1) > SPATIAL_MAX_CELLS) { index.slow.push(i); return; }
    index.bounds[i] = [x - radius, y - radius, x + radius, y + radius];
    for (let a = x0; a <= x1; a++) {
      let column = index.cells.get(a);
      if (!column) index.cells.set(a, column = new Map());
      for (let b = y0; b <= y1; b++) {
        let cell = column.get(b);
        if (!cell) column.set(b, cell = []);
        cell.push(i);
      }
    }
  }
  function spatialCandidates(index, x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const cell = index.cells.get(Math.floor(x / SPATIAL_CELL))?.get(Math.floor(y / SPATIAL_CELL)) || [];
    const result = index.slow.slice();
    for (const i of cell) {
      const b = index.bounds[i];
      if (x >= b[0] && y >= b[1] && x <= b[2] && y <= b[3]) result.push(i);
    }
    return result.sort((a, b) => a - b);
  }
  function regularCVInnovation(p, first, last, accelerationNoise) {
    const scale = Math.max(p[2][2], p[3][3], Math.abs(p[2][3]));
    const a = p[0][2], b = (p[0][3] + p[1][2]) / 2, d = p[1][3];
    let xx = p[0][0], xy = p[0][1], yy = p[1][1];
    let magnitude = Math.abs(xx) + 2 * Math.abs(xy) + Math.abs(yy);
    if (scale) {
      const vx = p[2][2] / scale, vxy = p[2][3] / scale, vy = p[3][3] / scale;
      const det = vx * vy - vxy * vxy, divisor = scale * det;
      if (!(det > 256 * Number.EPSILON) || !(divisor > 0)) return false;
      const x0 = a * a * vy, x1 = 2 * a * b * vxy, x2 = b * b * vx;
      const y0 = b * b * vy, y1 = 2 * b * d * vxy, y2 = d * d * vx;
      const z0 = a * b * vy, z1 = a * d * vxy, z2 = b * b * vxy, z3 = b * d * vx;
      xx -= (x0 - x1 + x2) / divisor;
      yy -= (y0 - y1 + y2) / divisor;
      xy -= (z0 - z1 - z2 + z3) / divisor;
      magnitude += (Math.abs(x0) + Math.abs(x1) + Math.abs(x2) +
        Math.abs(y0) + Math.abs(y1) + Math.abs(y2) +
        2 * (Math.abs(z0) + Math.abs(z1) + Math.abs(z2) + Math.abs(z3))) / divisor * (1 + 1 / det);
    } else if (a || b || d) return false;
    const noise = accelerationNoise ** 2;
    magnitude += Math.abs(p[0][0]) + Math.abs(p[0][1]) + Math.abs(p[1][1]) +
      last * (2 * Math.abs(p[0][2]) + Math.abs(p[0][3]) + Math.abs(p[1][2]) + 2 * Math.abs(p[1][3])) +
      last * last * (p[2][2] + Math.abs(p[2][3]) + p[3][3]) + 2 * noise * last ** 3 / 3;
    // A−B·D⁻¹·B bounds A+2hB+h²D. Keep the determinant floor inactive.
    const lower = (xx + yy - Math.hypot(xx - yy, 2 * xy)) / 2 + noise * first ** 3 / 3 -
      64 * Number.EPSILON * magnitude;
    return Number.isFinite(lower) && lower >= 2e-10;
  }
  function associationForecastReach(state, first, last, mu = 0, accelerationNoise = .025, mode = "cv") {
    if (!Number.isFinite(first) || !Number.isFinite(last) || first < state.epoch || last < first) return null;
    const p = state.covariance;
    if (!p || p[2]?.[2] < 0 || p[3]?.[3] < 0) return null;
    const scale = Math.max(p[2]?.[2], p[3]?.[3], Math.abs(p[2]?.[3]));
    if (scale && p[2][2] / scale * (p[3][3] / scale) < (p[2][3] / scale) ** 2) return null;
    const a = coalescenceReach(state, first, mu, accelerationNoise, mode);
    const b = coalescenceReach(state, last, mu, accelerationNoise, mode);
    if (!a || !b) return null;
    const firstAge = first - state.epoch, lastAge = last - state.epoch;
    if (!regularCVInnovation(p, firstAge > 1e-9 ? firstAge : 0, lastAge > 1e-9 ? lastAge : 0, accelerationNoise)) return null;
    // For a PSD CV covariance, every directional position variance is convex
    // on h≥0 (quadratic prior plus cubic process noise). Endpoints bound λmax.
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2,
      radius: Math.hypot(b.x - a.x, b.y - a.y) / 2 + 4 * Math.max(a.sigma, b.sigma) };
  }
  function associationReachIndex(contacts, measurements, maxSpeed, evidence, forecastEnvelope) {
    let first = Infinity, last = -Infinity, sigma = 0;
    for (const m of measurements) {
      first = Math.min(first, m.epoch); last = Math.max(last, m.epoch);
      sigma = Math.max(sigma, measurementBoundSigma(m));
    }
    const index = spatialIndex();
    for (let i = 0; i < contacts.length; i++) {
      const q = contacts[i], entry = evidence[i];
      if (!entry) continue;
      const fix = entry.ordered.at(-1);
      // The neighbor-measurement disk is independent of the prediction model.
      // λmax(R+F) ≤ λmax(R)+λmax(F) ≤ (σR+σF)².
      if (!fix || first < fix.epoch || !Number.isFinite(first) || !Number.isFinite(last) || !(maxSpeed >= 0)) {
        index.slow.push(i); continue;
      }
      const radius = maxSpeed * (last - fix.epoch) + 4 * (sigma + measurementBoundSigma(fix));
      const posterior = entry.posterior;
      const forecast = posterior && forecastEnvelope?.(posterior, first, last);
      if (forecast && forecast.radius + 4 * sigma < radius)
        addSpatialReach(index, i, forecast.x, forecast.y, forecast.radius + 4 * sigma);
      else addSpatialReach(index, i, fix.x, fix.y, radius);
    }
    return index;
  }
  function edgeScratch() {
    return { measurements: new Int32Array(256), contacts: new Int32Array(256),
      costs: new Float64Array(256), handoffs: new Uint8Array(256), order: [] };
  }
  const activeEdgePool = [edgeScratch()], bearingEdgePool = [edgeScratch()];
  function appendAssociationEdge(edges, m, q, cost, handoff = 0) {
    const i = edges.order.length;
    if (i === edges.costs.length) for (const key of ["measurements", "contacts", "costs", "handoffs"]) {
      const grown = new edges[key].constructor(i * 2); grown.set(edges[key]); edges[key] = grown;
    }
    edges.measurements[i] = m; edges.contacts[i] = q; edges.costs[i] = cost; edges.handoffs[i] = handoff;
    edges.order.push(i);
  }
  // Passive bearings carry no range, so a contact's bearing rate is the only
  // kinematic memory available for association. Fast close passes sweep
  // bearings faster than the fixed legacy gate; predict with the delivered
  // rate and match a whole scan by sorted innovation so one return cannot
  // steal a neighbour's hypothesis and force a duplicate.
  const BEARING_ASSOCIATION = "scan-rate-v1";
  const BEARING_GATE = 0.12, BEARING_RATE_GATE = 0.1, BEARING_UNKNOWN_RATE_GATE = 0.4, BEARING_GATE_HORIZON = 5;
  function bearingInnovation(q, m) {
    const dt = m.epoch - q.epoch, rated = Number.isFinite(q.bearingRate);
    if (dt > 180) return null;
    const predicted = q.bearing + (rated ? q.bearingRate * dt : 0);
    const gate = BEARING_GATE + (rated ? BEARING_RATE_GATE : BEARING_UNKNOWN_RATE_GATE) * Math.min(BEARING_GATE_HORIZON, Math.abs(dt));
    const innovation = Math.abs(wrapAngle(m.bearing - predicted));
    return innovation < gate ? innovation : null;
  }
  function associateBearingScan(measurements, contacts) {
    const edges = bearingEdgePool.pop() || edgeScratch();
    try { return associateBearingEdges(measurements, contacts, edges); }
    finally { bearingEdgePool.push(edges); }
  }
  function associateBearingEdges(measurements, contacts, edges) {
    const assignments = new Map(), used = new Set();
    edges.order.length = 0;
    const first = measurements[0];
    // v20 flash bearings and module bearings are separate track families.
    const candidates = contacts.filter(q => q.kind === "bearing" && q.sourceId === first.sourceId && !q.mergedInto &&
      (q.layer ?? 0) === (first.layer ?? 0) && (!first.scanId || q.scanId !== first.scanId) &&
      (q.channel === "flash") === (first.channel === "flash"));
    for (let i = 0; i < measurements.length; i++) for (let j = 0; j < candidates.length; j++) {
      const m = measurements[i], q = candidates[j];
      if (q._crossFix) continue;
      const cost = bearingInnovation(q, m);
      if (cost !== null) appendAssociationEdge(edges, i, j, cost);
    }
    edges.order.sort((a, b) => edges.costs[a] - edges.costs[b] ||
      candidates[edges.contacts[b]].epoch - candidates[edges.contacts[a]].epoch ||
      observationOrder(measurements[edges.measurements[a]], measurements[edges.measurements[b]]) ||
      candidates[edges.contacts[a]].id.localeCompare(candidates[edges.contacts[b]].id));
    for (const i of edges.order) {
      const m = measurements[edges.measurements[i]], q = candidates[edges.contacts[i]];
      if (assignments.has(m.observationId) || used.has(q.id)) continue;
      assignments.set(m.observationId, q); used.add(q.id);
    }
    return assignments;
  }
  function updateBearingRate(q, m) {
    const dt = m.epoch - q.epoch;
    if (!(dt > 0.05)) return;
    const measured = wrapAngle(m.bearing - q.bearing) / dt;
    q.bearingRate = Number.isFinite(q.bearingRate) ? q.bearingRate + 0.5 * (measured - q.bearingRate) : measured;
  }
  // Scan-wide sorted-edge matching, not a global/multimodal association solver.
  function associateScanReturns(measurements, contacts, predictAt, maxSpeed, propagate = null, diagnostics = true, forecastEnvelope = null) {
    const edges = activeEdgePool.pop() || edgeScratch();
    try { return associateScanEdges(measurements, contacts, predictAt, maxSpeed, propagate, diagnostics, forecastEnvelope, edges); }
    finally { activeEdgePool.push(edges); }
  }
  function associateScanEdges(measurements, contacts, predictAt, maxSpeed, propagate, diagnostics, forecastEnvelope, edges) {
    const assignments = new Map(), gates = new Map();
    edges.order.length = 0;
    const predictions = new Map(), evidence = new Array(contacts.length), layers = new Set();
    for (const m of measurements) layers.add(m.layer ?? 0);
    for (let i = 0; i < contacts.length; i++) {
      const q = contacts[i];
      if (!q.mergedInto && layers.has(q.layer ?? 0)) evidence[i] = indexEvidence(q._evidence || []);
    }
    // Full rejection diagnostics retain the original first failing gate.
    const broad = associationReachIndex(contacts, measurements, maxSpeed, evidence, diagnostics ? null : forecastEnvelope);
    for (let i = 0; i < measurements.length; i++) {
      const m = measurements[i], survivors = spatialCandidates(broad, m.x, m.y);
      const rejected = [];
      const checked = diagnostics || !survivors ? null : survivors;
      const admitted = diagnostics && survivors ? new Set(survivors) : null;
      for (let k = 0; k < (checked ? checked.length : contacts.length); k++) {
        const j = checked ? checked[k] : k, q = contacts[j], index = evidence[j];
        if (q.mergedInto) continue;
        if ((q.layer ?? 0) !== (m.layer ?? 0)) continue;
        const last = q._evidence?.at(-1)?.epoch ?? q._measurement?.epoch ?? q.measurementEpoch ?? q.epoch;
        if (m.epoch - last > 180 || m.scanId && index.scans.has(m.scanId)) {
          if (diagnostics) rejected.push({ contactId: q.id, allowed: false,
            ...(m.epoch - last > 180 ? { reason: "unsupported-hypothesis", lastObservedAt: last } :
              { reason: "scan-already-assigned" }) });
          continue;
        }
        if (admitted && !admitted.has(j)) {
          const reach = neighborReachRejection(index.ordered, m, maxSpeed);
          if (reach) { rejected.push({ contactId: q.id, ...reach }); continue; }
        }
        let prediction = predictions.get(q), forecast;
        if (!prediction) {
          forecast = predictAt(q, m.epoch);
          predictions.set(q, prediction = { epoch: m.epoch, forecast, epochs: null });
        } else if (prediction.epoch === m.epoch) forecast = prediction.forecast;
        else {
          const epochs = prediction.epochs ||= new Map([[prediction.epoch, prediction.forecast]]);
          if (!epochs.has(m.epoch)) epochs.set(m.epoch, predictAt(q, m.epoch));
          forecast = epochs.get(m.epoch);
        }
        const gate = associationGate(q, m, forecast, maxSpeed, propagate, index);
        if (gate.allowed) appendAssociationEdge(edges, i, j, gate.cost, sourceHandoff(q, m, index));
        else if (diagnostics) rejected.push({ contactId: q.id, ...gate });
      }
      gates.set(m.observationId, rejected);
    }
    edges.order.sort((a, b) => edges.handoffs[a] - edges.handoffs[b] || edges.costs[a] - edges.costs[b] ||
      measurements[edges.measurements[a]].bearing - measurements[edges.measurements[b]].bearing ||
      observationOrder(measurements[edges.measurements[a]], measurements[edges.measurements[b]]) ||
      contacts[edges.contacts[a]].id.localeCompare(contacts[edges.contacts[b]].id));
    const usedContacts = new Set();
    for (const i of edges.order) {
      const m = measurements[edges.measurements[i]], q = contacts[edges.contacts[i]];
      if (assignments.has(m.observationId) || usedContacts.has(q.id)) continue;
      assignments.set(m.observationId, q); usedContacts.add(q.id);
    }
    return { assignments, gates };
  }
  const TRACK_COALESCENCE = Object.freeze({ liveSeconds: 10, confirmations: 3, mergeDistance2: 4, occlusionDistance2: 9.488 });
  function fleetContactAddress(id) {
    if (typeof id !== "string" || !id.startsWith("fleet:")) return null;
    return Targeting.decodePair(id.slice(6));
  }
  function contactOriginKey(origin) {
    return `${origin?.observerId}\n${origin?.trackId}`;
  }
  function contactOrigins(contact) {
    return [contact.origin || { observerId: contact.ownerId ?? contact.observerId, trackId: contact.id }];
  }
  const contactEvidenceEpoch = Targeting.evidenceEpoch;
  function contactExpired(contact, at) {
    return at - contactEvidenceEpoch(contact) > 180;
  }
  function contactIsTarget(contact, order) {
    return !!order && (order.targetId && contactMatchesId(contact, order.targetId) ||
      order.targetIds?.some(id => contactMatchesId(contact, id)) ||
      order.legs?.some(leg => contactIsTarget(contact, leg)));
  }
  const contactSource = Targeting.source, contactMatchesId = Targeting.matches;
  const resolveDeliveredContact = Targeting.resolve, pointingSolution = Targeting.pointing;
  const rangedTrackIndexes = new WeakMap();
  function invalidateDeliveredContacts(contacts) {
    Targeting.invalidate(contacts);
    rangedTrackIndexes.delete(contacts);
  }
  function rangedFreshTracks(contacts, at) {
    let index = rangedTrackIndexes.get(contacts);
    if (index && at >= index.at && at <= index.until) return index.tracks;
    const tracks = new Set();
    let until = Infinity;
    for (const q of contacts) if (!q.mergedInto && q.kind === "track" &&
        Number.isFinite(q.observations) && q.observations >= 2 && at - contactEvidenceEpoch(q) <= 8) {
      tracks.add(q); until = Math.min(until, contactEvidenceEpoch(q) + 8);
    }
    rangedTrackIndexes.set(contacts, { at, until, tracks });
    return tracks;
  }
  function firstContactById(contacts, id, receiver, kind) {
    const idx = Targeting.isBubbleScoped(contacts) ? Targeting.bubbleIndex(contacts) : Targeting.index(contacts);
    const claim = idx.get(id);
    if (!claim) return;
    if (!Array.isArray(claim)) return !claim.mergedInto && !claim.supersededBy && (!kind || claim.kind === kind) &&
      (!receiver || (claim.layer ?? 0) === (receiver.layer ?? 0)) ? claim : undefined;
    for (const contact of claim) if (!contact.mergedInto && !contact.supersededBy && (!kind || contact.kind === kind) &&
        (!receiver || (contact.layer ?? 0) === (receiver.layer ?? 0))) return contact;
  }
  function mergeDeliveredContacts(receiver, local, delivered, at) {
    const preferred = (a, b) => contactEvidenceEpoch(a) > contactEvidenceEpoch(b) ||
      contactEvidenceEpoch(a) === contactEvidenceEpoch(b) && contactSource(a, receiver.id) === "own" ? a : b;
    const result = [], byId = new Map(), byObservation = new Map(), byOrigin = new Map(), byAlias = new Map();
    const inputs = [...delivered, ...local].filter(q => !q.mergedInto && !q.supersededBy &&
      (q.deliveredAt ?? Infinity) <= at && (q.ownerId ?? q.observerId ?? receiver.id) === receiver.id),
      claims = new Map(), ambiguous = new Set();
    for (const q of inputs) for (const alias of q.aliases || []) {
      if (claims.has(alias) && claims.get(alias) !== q.id) ambiguous.add(alias);
      claims.set(alias, q.id);
    }
    for (const q of inputs) {
      const origin = contactOrigins(q)[0], key = `${contactOriginKey(origin)}\n${q.kind}\n${q.layer ?? 0}`;
      const originAddress = `fleet:${Targeting.encodePair(origin.observerId, origin.trackId)}`;
      const addresses = [q.id, originAddress,
        ...(q.aliases || []), ...(q.mergedFrom || [])].filter(id => !ambiguous.has(id));
      const raw = q.channel !== "passive-cross-fix";
      let index = byId.get(q.id) ?? (raw ? byObservation.get(q.observationId) : undefined) ?? byOrigin.get(key);
      if (index === undefined) for (const address of addresses)
        if (byAlias.has(address)) { index = byAlias.get(address); break; }
      if (index === undefined) result.push(q);
      else {
        const old = result[index], chosen = preferred(q, old);
        result[index] = { ...chosen, aliases: [...new Set([old.id, q.id, ...(old.aliases || []),
          ...(q.aliases || []), originAddress])] };
      }
      const position = index ?? result.length - 1;
      for (const address of addresses) {
        const other = byAlias.get(address);
        if (other === undefined || other === position || !result[other]) continue;
        const previous = result[position], joined = result[other];
        result[position] = { ...preferred(previous, joined),
          aliases: [...new Set([previous.id, joined.id, ...(previous.aliases || []), ...(joined.aliases || [])])] };
        result[other] = null;
        for (const map of [byId, byObservation, byOrigin, byAlias])
          for (const [key, value] of map) if (value === other) map.set(key, position);
      }
      byId.set(q.id, position); byOrigin.set(key, position);
      for (const address of addresses) byAlias.set(address, position);
      if (raw && q.observationId !== undefined) byObservation.set(q.observationId, position);
    }
    return result.filter(Boolean);
  }
  function trackFixes(contact) {
    const own = contact._evidence || (contact.measurement ? [contact.measurement] : []);
    return contact._coalescenceEvidence?.length ? [...own, ...contact._coalescenceEvidence] : own;
  }
  const contactScanIndex = new WeakMap();
  function contactScans(contact) {
    const ev = contact._evidence, co = contact._coalescenceEvidence, meas = contact.measurement;
    const evLen = ev ? ev.length : 0, coLen = co ? co.length : 0;
    const cached = contactScanIndex.get(contact);
    if (cached && cached.ev === ev && cached.evLen === evLen && cached.co === co &&
        cached.coLen === coLen && cached.meas === meas) return cached.scans;
    const scans = new Map();
    if (ev) {
      for (let i = 0; i < evLen; i++) { const fix = ev[i]; if (fix.scanId) scans.set(fix.scanId, fix.observationId); }
    } else if (meas && meas.scanId) {
      scans.set(meas.scanId, meas.observationId);
    }
    if (co) {
      for (let i = 0; i < coLen; i++) { const fix = co[i]; if (fix.scanId) scans.set(fix.scanId, fix.observationId); }
    }
    contactScanIndex.set(contact, { ev, evLen, co, coLen, meas, scans });
    return scans;
  }
  function distinctTrackReturns(a, b, indexes) {
    if (a.resolvedWith?.includes(b.id) || b.resolvedWith?.includes(a.id)) return true;
    const scans = contactScans(a);
    if (!scans.size) return false;
    const ev = b._evidence;
    if (ev) {
      for (let i = 0; i < ev.length; i++) {
        const fix = ev[i];
        if (fix.scanId && scans.has(fix.scanId) && scans.get(fix.scanId) !== fix.observationId) return true;
      }
    } else if (b.measurement) {
      const fix = b.measurement;
      if (fix.scanId && scans.has(fix.scanId) && scans.get(fix.scanId) !== fix.observationId) return true;
    }
    const co = b._coalescenceEvidence;
    if (co) {
      for (let i = 0; i < co.length; i++) {
        const fix = co[i];
        if (fix.scanId && scans.has(fix.scanId) && scans.get(fix.scanId) !== fix.observationId) return true;
      }
    }
    return false;
  }
  function trackDistanceProjection(q, epoch) {
    if (![q.x, q.y, q.vx, q.vy, q.epoch, epoch].every(Number.isFinite)) return null;
    const dt = epoch - q.epoch;
    let p = q.covariance;
    if (!p) {
      if (![q.positionSigma, q.velocitySigma].every(v => Number.isFinite(v) && v >= 0)) return null;
      p = matrix(4, (i, j) => i === j ? (i < 2 ? q.positionSigma : q.velocitySigma) ** 2 : 0);
    }
    if (p.length !== 4 || typeof p.some !== "function") return null;
    for (let i = 0; i < 4; i++) if (p[i]?.length !== 4 || typeof p[i].every !== "function" ||
      !p[i].every(Number.isFinite)) return null;
    const covariance = new Float64Array(16);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++)
      covariance[i * 4 + j] = p[i][j] + (i < 2 ? dt * p[i + 2][j] : 0) +
        (j < 2 ? dt * p[i][j + 2] : 0) + (i < 2 && j < 2 ? dt * dt * p[i + 2][j + 2] : 0);
    return { state: [q.x + q.vx * dt, q.y + q.vy * dt, q.vx, q.vy], covariance };
  }
  const distanceCovariance = new Float64Array(16), distanceCholesky = new Float64Array(16),
    distanceResidual = new Float64Array(4);
  function trackDistance2(a, b, epoch = Math.max(a.epoch, b.epoch), projections) {
    if ((a.layer ?? 0) !== (b.layer ?? 0)) return Infinity;
    function projection(q) {
      if (!projections) return trackDistanceProjection(q, epoch);
      const key = projections.byId ? q.id : q;
      if (!projections.has(key)) projections.set(key, trackDistanceProjection(q, epoch));
      return projections.get(key);
    }
    const pa = projection(a), pb = projection(b);
    if (!pa || !pb) return Infinity;
    // Unknown cross-track correlation: compare the sum, never fuse posteriors
    // or claim that two correlated estimates supply independent precision.
    const p = distanceCovariance, l = distanceCholesky, z = distanceResidual;
    for (let i = 0; i < 16; i++) p[i] = pa.covariance[i] + pb.covariance[i];
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j <= i; j++) {
        let value = (p[i * 4 + j] + p[j * 4 + i]) / 2;
        if (i === j) value += 1e-12;
        for (let k = 0; k < j; k++) value -= l[i * 4 + k] * l[j * 4 + k];
        if (i === j && !(value > 0)) return Infinity;
        l[i * 4 + j] = i === j ? Math.sqrt(value) : value / l[j * 4 + j];
      }
      let value = pa.state[i] - pb.state[i];
      for (let j = 0; j < i; j++) value -= l[i * 4 + j] * z[j];
      z[i] = value / l[i * 4 + i];
    }
    return z.reduce((sum, value) => sum + value * value, 0);
  }
  function indistinguishableTracks(a, b, epoch, projections) {
    return !distinctTrackReturns(a, b, projections?.returns) &&
      trackDistance2(a, b, epoch, projections) <= TRACK_COALESCENCE.occlusionDistance2;
  }
  function sameCoalescenceHistory(a = [], b = []) {
    return a === b || a.length === b.length && a.every((p, i) => {
      const q = b[i];
      return p.scan === q.scan && p.epoch === q.epoch && p.count === q.count &&
        p.ids.length === q.ids.length && p.ids.every((id, j) => id === q.ids[j]);
    });
  }
  function coalesceTrackPicture(pictures, contacts, time, previous, predictAt, mutable = false, reachAt) {
    const cached = pictures.get(contacts);
    // A merge changes separation evidence; different member confirmation histories also need a real pass.
    const result = cached && cached.time === time && !cached.result.merges.length && sameCoalescenceHistory(cached.previous, previous) ?
      cached.result : coalesceTracks(contacts, time, previous, predictAt, mutable, reachAt);
    pictures.set(contacts, { previous, result, time });
    return result;
  }
  function coalescenceReach(q, time, mu = 0, accelerationNoise = 0, mode = "cv", propagated = true) {
    if (mu !== 0 && mode === "gravity" || ![q.x, q.y, q.vx, q.vy, q.epoch, time].every(Number.isFinite)) return null;
    const age = time - q.epoch;
    if (q.covariance && age < 0) return null;
    const h = q.covariance && propagated ? age > 1e-9 ? age : 0 : age, p = q.covariance;
    let xx, xy, yy, magnitude;
    if (p) {
      if (p.length !== 4) return null;
      for (let i = 0; i < 4; i++) {
        if (!p[i] || p[i].length !== 4) return null;
        for (let j = 0; j < 4; j++) if (!Number.isFinite(p[i][j])) return null;
      }
      const noise = h > 0 ? accelerationNoise ** 2 * h ** 3 / 3 : 0;
      xx = p[0][0] + h * p[2][0] + h * p[0][2] + h * h * p[2][2] + noise;
      xy = p[0][1] + h * p[2][1] + h * p[0][3] + h * h * p[2][3];
      yy = p[1][1] + h * p[3][1] + h * p[1][3] + h * h * p[3][3] + noise;
      for (let i = 0; i < 4; i++) for (let j = 0; j < i; j++) if (p[i][j] !== p[j][i]) return null;
      magnitude = Math.abs(p[0][0]) + Math.abs(h * p[2][0]) + Math.abs(h * p[0][2]) + Math.abs(h * h * p[2][2]) +
        Math.abs(p[0][1]) + Math.abs(h * p[2][1]) + Math.abs(h * p[0][3]) + Math.abs(h * h * p[2][3]) +
        Math.abs(p[1][1]) + Math.abs(h * p[3][1]) + Math.abs(h * p[1][3]) + Math.abs(h * h * p[3][3]) + 2 * Math.abs(noise);
    } else {
      if (![q.positionSigma, q.velocitySigma].every(v => Number.isFinite(v) && v >= 0)) return null;
      xx = yy = q.positionSigma ** 2 + h * h * q.velocitySigma ** 2; xy = 0;
      magnitude = 2 * xx;
    }
    if (xx < 0 || yy < 0 || xx * yy < xy * xy) return null;
    return { x: q.x + q.vx * h, y: q.y + q.vy * h,
      // Inflate by the absolute CV terms, not the cancelled result.
      sigma: Math.sqrt(Math.max(1e-12, (xx + yy + Math.hypot(xx - yy, 2 * xy)) / 2) +
        1e-12 + 64 * Number.EPSILON * magnitude) };
  }
  const identityTrack = q => q;
  const linearCoalescenceReach = (q, time) => coalescenceReach(q, time, 0, 0, "cv", false);
  function coalesceTracks(contacts, time, previous = [], predictAt = identityTrack, mutable = false,
    reachAt = predictAt === identityTrack ? linearCoalescenceReach : null) {
    invalidateDeliveredContacts(contacts);
    const live = contacts.filter(q => !q.mergedInto && q.kind === "track" &&
      time - q.deliveredAt <= TRACK_COALESCENCE.liveSeconds)
      .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id.localeCompare(b.id));
    if (live.length < 2) {
      for (const q of live) if (q.resolvedWith) q.resolvedWith = [];
      return { pairs: [], merges: [] };
    }
    const prior = new Map(previous.map(pair => [pair.ids.join("\n"), pair]));
    const pairs = [], merges = [], fixes = new Map(), states = new Map(), summaries = new Map();
    function summarizeFixes(q, evidence) {
      const scans = new Map();
      let first = Infinity, last = -Infinity;
      for (const m of evidence) {
        if (m.scanId) scans.set(m.scanId, m.observationId);
        first = Math.min(first, m.epoch); last = Math.max(last, m.epoch);
      }
      summaries.set(q, { scans, first, last });
    }
    for (const q of live) {
      if (q.resolvedWith) q.resolvedWith = [];
      if (q._coalescenceEvidence) q._coalescenceEvidence = q._coalescenceEvidence.filter(m =>
        m.epoch >= time - TRACK_COALESCENCE.liveSeconds);
      fixes.set(q, trackFixes(q).filter(m => m.epoch <= time && m.epoch >= time - TRACK_COALESCENCE.liveSeconds));
      summarizeFixes(q, fixes.get(q));
    }
    let broad = null, reaches = null;
    if (reachAt) {
      reaches = live.map(q => summaries.get(q).scans.size >= 3 ? reachAt(q, time) : null);
      const maxSigma = Math.max(0, ...reaches.map(r => r?.sigma ?? 0));
      broad = spatialIndex();
      for (let i = 0; i < live.length; i++) {
        const r = reaches[i];
        if (!r) broad.slow.push(i);
        else addSpatialReach(broad, i, r.x, r.y, 2 * (r.sigma + maxSigma));
      }
    }
    let neighbors;
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j];
      if (a.mergedInto || b.mergedInto || (a.layer ?? 0) !== (b.layer ?? 0)) continue;
      const af = fixes.get(a), bf = fixes.get(b);
      const as = summaries.get(a), bs = summaries.get(b), scanMap = as.scans;
      if (bf.some(m => m.scanId && scanMap.has(m.scanId) && scanMap.get(m.scanId) !== m.observationId)) {
        (a.resolvedWith ||= []).push(b.id); (b.resolvedWith ||= []).push(a.id); continue;
      }
      if (as.scans.size < 3 || bs.scans.size < 3) continue;
      if (Math.max(as.first, bs.first) > Math.min(as.last, bs.last)) continue;
      if (broad && reaches[i]) {
        if (neighbors?.index !== i) neighbors = { index: i, candidates: new Set(spatialCandidates(broad, reaches[i].x, reaches[i].y)) };
        if (!neighbors.candidates.has(j)) continue;
      }
      for (const q of [a, b]) if (!states.has(q)) states.set(q, predictAt(q, time));
      const distance2 = trackDistance2(states.get(a), states.get(b), time);
      if (!(distance2 <= TRACK_COALESCENCE.mergeDistance2)) continue;
      const ids = [a.id, b.id], candidate = prior.get(ids.join("\n"));
      const old = candidate?.epoch >= time - TRACK_COALESCENCE.liveSeconds ? candidate : null;
      let latest = null;
      for (const rows of [af, bf]) for (const m of rows)
        if (!latest || m.epoch > latest.epoch || m.epoch === latest.epoch && observationOrder(m, latest) < 0) latest = m;
      const scan = latest.scanId, epoch = latest.epoch;
      const count = old ? old.count + +(scan !== old.scan && epoch > old.epoch) : 1;
      if (count < TRACK_COALESCENCE.confirmations) { pairs.push({ ids, scan, epoch, count }); continue; }
      b.mergedInto = a.id; b.retiredAt = time;
      a.mergedFrom = [...new Set([...(a.mergedFrom || []), b.id, ...(b.mergedFrom || [])])].sort();
      a.aliases = [...new Set([...(a.aliases || []), ...(b.aliases || []),
        `fleet:${Targeting.encodePair(contactOrigins(b)[0].observerId, contactOrigins(b)[0].trackId)}`])];
      a._coalescenceEvidence = [...new Map([...(a._coalescenceEvidence || []), ...bf]
        .map(m => [m.observationId, m])).values()];
      fixes.set(a, [...new Map([...af, ...bf].map(m => [m.observationId, m])).values()]);
      summarizeFixes(a, fixes.get(a));
      a.resolvedWith = [...new Set([...(a.resolvedWith || []), ...(b.resolvedWith || [])])];
      a.estimatedDamage = (a.estimatedDamage || 0) + (b.estimatedDamage || 0);
      const diagnostic = { survivorId: a.id, retiredId: b.id, time, distance2, confirmations: count,
        reason: "persistent-receiver-local-coalescence" };
      a.lastMerge = diagnostic; b.mergeDiagnostic = diagnostic;
      merges.push(diagnostic);
    }
    const liveIds = new Set(live.filter(q => !q.mergedInto).map(q => q.id));
    return { pairs: pairs.filter(pair => pair.ids.every(id => liveIds.has(id))), merges };
  }
  function normalizedInnovation(predicted, measurement) {
    const p = predicted.covariance, r = fixCovariance(measurement);
    const xx = p[0][0] + r[0][0], xy = p[0][1] + r[0][1], yx = p[1][0] + r[1][0], yy = p[1][1] + r[1][1];
    const det = Math.max(1e-20, xx * yy - xy * yx);
    const dx = measurement.x - predicted.x, dy = measurement.y - predicted.y;
    return { det, innovation: (yy * dx * dx - (xy + yx) * dx * dy + xx * dy * dy) / det };
  }
  function fixCovariance(m) {
    return m.positionCovariance || [[m.positionSigma ** 2, 0], [0, m.positionSigma ** 2]];
  }
  // A one-point track's velocity prior (initialTrack: maxSpeed/2) swept over
  // the epoch gap must stay within the fix's own widest uncertainty for a
  // second return to be positional confirmation rather than velocity evidence.
  function epochSeparated(a, b, maxSpeed) {
    return Math.abs(a.epoch - b.epoch) * maxSpeed / 2 > Math.min(axisSigma(fixCovariance(a)), axisSigma(fixCovariance(b)));
  }
  function velocityInitiated(contact, maxSpeed, index) {
    const evidence = contact._evidence || [];
    if (contact._anchor) return true;
    if (index?.initiated.has(maxSpeed)) return index.initiated.get(maxSpeed);
    for (let i = 0; i < evidence.length; i++) for (let j = i + 1; j < evidence.length; j++)
      if (evidence[i].sourceId === evidence[j].sourceId && epochSeparated(evidence[i], evidence[j], maxSpeed)) {
        index?.initiated.set(maxSpeed, true); return true;
      }
    index?.initiated.set(maxSpeed, false);
    return false;
  }
  // Different sources may carry different systematic displacement (for
  // example deception rotating each return about its own receiver). A blended
  // posterior can sit between two such streams and fit neither next scan, so
  // a return joins another source's hypothesis only when it agrees with that
  // source's latest fix. Before one source's own returns initiate velocity,
  // the comparison is positional: the diffuse velocity prior must not let
  // coincident disagreement pose as motion. Rejection costs at most a
  // separate hypothesis for this source, which persistent coalescence merges
  // once the streams prove indistinguishable.
  function crossSourceDisagreement(contact, measurement, maxSpeed, propagate, index = indexEvidence(contact._evidence || [])) {
    if (!measurement.sourceId) return null;
    const initiated = velocityInitiated(contact, maxSpeed, index);
    if (!initiated && index.latestBySource.has(measurement.sourceId)) return null;
    const velocity = initiated && contact.covariance ? contact.covariance : null;
    for (const fix of index.latestBySource.values()) {
      if (fix.sourceId === measurement.sourceId) continue;
      const [from, to] = fix.epoch <= measurement.epoch ? [fix, measurement] : [measurement, fix];
      const r = fixCovariance(from);
      let state = { x: from.x, y: from.y, vx: velocity ? contact.vx : 0, vy: velocity ? contact.vy : 0, epoch: from.epoch,
        covariance: [[r[0][0], r[0][1], 0, 0], [r[1][0], r[1][1], 0, 0],
          [0, 0, velocity ? velocity[2][2] : 0, velocity ? velocity[2][3] : 0], [0, 0, velocity ? velocity[3][2] : 0, velocity ? velocity[3][3] : 0]] };
      if (velocity && propagate) state = propagate(state, to.epoch);
      else if (velocity) {
        const h = to.epoch - from.epoch, p = state.covariance;
        state = { ...state, x: state.x + h * state.vx, y: state.y + h * state.vy, covariance: matrix(4, (i, j) => p[i][j] +
          (i < 2 ? h * p[i + 2][j] : 0) + (j < 2 ? h * p[i][j + 2] : 0) + (i < 2 && j < 2 ? h * h * p[i + 2][j + 2] : 0)) };
      }
      const innovation = normalizedInnovation(state, to).innovation;
      if (innovation > 16) return { sourceInnovation: innovation, disagreeingObservationId: fix.observationId };
    }
    return null;
  }
  function crossSourceGate(contact, measurement, maxSpeed, propagate, innovation, index) {
    const found = crossSourceDisagreement(contact, measurement, maxSpeed, propagate, index);
    return found && { allowed: false, reason: "cross-source-returns-disagree", ...found, ...(innovation === undefined ? {} : { innovation }) };
  }
  // Delayed relays arrive out of order. Gating only against the prefix lets
  // a return that disagrees with already-fused later evidence (for example
  // per-source displaced deception) yank the replayed posterior so that no
  // source's next return fits it, fragmenting one hypothesis per scan.
  // Association must be consistent with the whole replayed window.
  function replayedSuffixGate(posterior, neighbors, measurement, propagate, innovation) {
    let state = posterior;
    for (const fix of neighbors) {
      if (fix.epoch <= measurement.epoch) continue;
      const forecast = propagate(state, fix.epoch), later = normalizedInnovation(forecast, fix).innovation;
      if (later > 16) return { allowed: false, reason: "replayed-later-evidence-outside-four-sigma-gate",
        innovation, laterInnovation: later, laterObservationId: fix.observationId };
      state = updateTrack(forecast, fix);
    }
    return null;
  }
  // Scan matching sorts this first: a source's own continuing hypothesis is
  // the association least exposed to cross-source systematic displacement,
  // so hand a return to another source's hypothesis only when none gates.
  function sourceHandoff(contact, measurement, index = indexEvidence(contact._evidence || [])) {
    return measurement.sourceId && !index.latestBySource.has(measurement.sourceId) ? 1 : 0;
  }
  // Bounded receiver-local composition of the live set for operators: it
  // distinguishes legitimate (source, target) breadth from fragmentation
  // without copying evidence into telemetry or errors.
    return {
      gravityJacobian, matrix, transpose, multiply, addMatrix, axisSigma,
      solveBearingNormal, fitPassiveBearings, passiveCrossFixes, publishPassiveFixes,
      appendPassiveRay, PASSIVE_CROSS_FIX, PASSIVE_RESOLUTION, BEARING_ASSOCIATION, TRACK_COALESCENCE,
      acceptedMeasurement, allocateContactId, associateBearingScan, associateScanReturns,
      associationForecastReach, associationGate, coalesceTrackPicture, coalesceTracks, coalescenceReach,
      contactEvidenceEpoch, contactExpired, contactIsTarget, contactMatchesId, contactOrigins, contactSource,
      estimateTrack, evidenceIds, evidenceStates, firstContactById, fleetContactAddress,
      indexEvidence, indistinguishableTracks, insertEvidence, invalidateDeliveredContacts,
      mergeDeliveredContacts, pointingSolution, propagateTrack, propagateTrackInto,
      rangedFreshTracks, replayCache, resolveDeliveredContact, trackDistance2, trackEvidenceOrder,
      trackScratch, updateBearingRate, updateTrack,
      normalizedInnovation, fixCovariance, epochSeparated, velocityInitiated,
      crossSourceDisagreement, crossSourceGate, replayedSuffixGate, sourceHandoff,
    };
  }
  return Object.freeze({ create });
});
