(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OrdinaryHistory = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
"use strict";
// Ordinary integration can replace/revisit its current partition after damage.
// Preserve its array sequence exactly.
const FIELDS = ["time", "x", "y", "vx", "vy", "layer", "segment"], BLOCK = 256;
const MODULE_FIELDS = [...FIELDS, "groupId", "team", "alive", "signature", "radius", "sensors",
  "deceptionGroups", "band", "driveOn", "shieldOn", "drive", "deceiver", "shieldHeading", "shieldWidth",
  "sensorOn", "deceptionHeading", "deceptionWidth", "deceptionMode", "deceptionTargetId", "sensorCount",
  "navigationAccelerationBound"];
function createHistory(samples = [], fields = samples.length ?
  [...new Set([...MODULE_FIELDS, ...samples.flatMap(Object.keys)])] : MODULE_FIELDS, quadratic = false) {
  const blocks = new Map();
  const layers = new Set();
  const mask = FIELDS.reduce((mask, key, i) => mask |
    (fields.includes(key) && (!samples.length || typeof samples[0][key] === "number") ? 1 << i : 0), 0);
  const metadataFields = fields.filter(key => !(mask & 1 << FIELDS.indexOf(key)));
  let first = 0, end = 0, descriptor, residualFirst, residualLast, ordered = true, regular = true, maxSpeed2 = 0,
    segmentBoundsDirty = false;
  const residualBracket = { valid: false };
  let radiusFirst = -1, radiusEnd = -1, radius = -Infinity;
  function write(index, point) {
    layers.add(point.layer ?? 0);
    radiusFirst = -1;
    residualBracket.valid = false; residualFirst = residualLast = undefined;
    if (!Number.isFinite(point.time) || index > first && point.time < timeAt(index - first - 1)) ordered = false;
    if (quadratic && index > first) {
      const previous = position(index - first - 1), block = blocks.get(Math.floor(previous / BLOCK)),
        offset = previous % BLOCK * FIELDS.length, dt = point.time - block.values[offset];
      if (!(dt > 0) || (point.layer ?? 0) !== (block.values[offset + 5] ?? 0) ||
          (point.segment ?? 0) !== (block.values[offset + 6] ?? 0)) regular = false;
      if (dt > 0) maxSpeed2 = Math.max(maxSpeed2,
        ((point.x - block.values[offset + 1]) ** 2 + (point.y - block.values[offset + 2]) ** 2) / (dt * dt));
    }
    if (quadratic && index < end) segmentBoundsDirty = true;
    let unchanged = !!descriptor;
    if (unchanged) for (let i = 0; i < metadataFields.length; i++)
      if (!Object.is(point[metadataFields[i]], descriptor[i])) { unchanged = false; break; }
    if (!unchanged) descriptor = metadataFields.map(key => point[key]);
    const id = Math.floor(index / BLOCK);
    if (!blocks.has(id)) blocks.set(id, { values: new Float64Array(BLOCK * FIELDS.length), rows: new Array(BLOCK),
      coefficients: quadratic ? new Float64Array(BLOCK * 3) : null });
    const block = blocks.get(id), slot = index % BLOCK;
    block.rows[slot] = descriptor;
    for (let i = 0; i < FIELDS.length; i++) if (mask & 1 << i) block.values[slot * FIELDS.length + i] = point[FIELDS[i]];
    if (quadratic) {
      block.coefficients[slot * 3] = 0;
      if (index > first) {
        const previous = index - 1, prior = blocks.get(Math.floor(previous / BLOCK));
        prior.coefficients[previous % BLOCK * 3] = 0;
      }
    }
  }
  function position(index) {
    if (index < 0) index += end - first;
    return Number.isInteger(index) && index >= 0 && index < end - first ? first + index : undefined;
  }
  function at(index) {
    const pos = position(index);
    if (pos === undefined) return undefined;
    const block = blocks.get(Math.floor(pos / BLOCK)), slot = pos % BLOCK, row = block.rows[slot];
    const point = {};
    for (let i = 0; i < metadataFields.length; i++) if (row[i] !== undefined) point[metadataFields[i]] = row[i];
    for (let i = 0; i < FIELDS.length; i++) if (mask & 1 << i) point[FIELDS[i]] = block.values[slot * FIELDS.length + i];
    return point;
  }
  function timeAt(index) {
    const pos = position(index);
    if (pos === undefined) return undefined;
    const block = blocks.get(Math.floor(pos / BLOCK)), slot = pos % BLOCK;
    return mask & 1 ? block.values[slot * FIELDS.length] : block.rows[slot][metadataFields.indexOf("time")];
  }
  function scalar(row, values, offset, field) {
    return mask & 1 << field ? values[offset + field] : row[metadataFields.indexOf(FIELDS[field])];
  }
  function kinematicsAt(index) {
    const pos = position(index);
    if (pos === undefined) return undefined;
    const block = blocks.get(Math.floor(pos / BLOCK)), slot = pos % BLOCK, row = block.rows[slot];
    const values = block.values, offset = slot * FIELDS.length;
    return { time: scalar(row, values, offset, 0), x: scalar(row, values, offset, 1), y: scalar(row, values, offset, 2),
      vx: scalar(row, values, offset, 3), vy: scalar(row, values, offset, 4),
      layer: scalar(row, values, offset, 5), segment: scalar(row, values, offset, 6) };
  }
  function lightConeResidual(time, receiverX, receiverY, receivedAt, c) {
    if (!history.length) return Infinity;
    if (residualFirst === undefined) { residualFirst = timeAt(0); residualLast = timeAt(-1); }
    if (time < residualFirst - 1e-9 || time > residualLast + 1e-9) return Infinity;
    let lo = 0, hi = history.length - 1;
    const bracket = residualBracket;
    if (!(ordered && bracket.valid && (time >= bracket.aTime || bracket.lo === 0) &&
        (time < bracket.bTime || bracket.hi === hi))) {
      while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (timeAt(mid) <= time) lo = mid; else hi = mid; }
      const a = position(lo), b = position(hi), ab = blocks.get(Math.floor(a / BLOCK)), bb = blocks.get(Math.floor(b / BLOCK));
      const ao = a % BLOCK * FIELDS.length, bo = b % BLOCK * FIELDS.length;
      const ar = ab.rows[a % BLOCK], br = bb.rows[b % BLOCK];
      bracket.lo = lo; bracket.hi = hi; bracket.valid = true;
      bracket.aTime = scalar(ar, ab.values, ao, 0); bracket.bTime = scalar(br, bb.values, bo, 0);
      bracket.ax = scalar(ar, ab.values, ao, 1); bracket.bx = scalar(br, bb.values, bo, 1);
      bracket.ay = scalar(ar, ab.values, ao, 2); bracket.by = scalar(br, bb.values, bo, 2);
      bracket.aLayer = scalar(ar, ab.values, ao, 5); bracket.bLayer = scalar(br, bb.values, bo, 5);
      bracket.aSegment = scalar(ar, ab.values, ao, 6); bracket.bSegment = scalar(br, bb.values, bo, 6);
    }
    const { aTime, bTime, ax, bx, ay, by } = bracket;
    if ((bracket.aLayer ?? 0) !== (bracket.bLayer ?? 0) || (bracket.aSegment ?? 0) !== (bracket.bSegment ?? 0)) {
      if (time >= bTime - 1e-12) return time + Math.hypot(bx - receiverX, by - receiverY) / c - receivedAt;
      if (time <= aTime + 1e-12) return time + Math.hypot(ax - receiverX, ay - receiverY) / c - receivedAt;
      return Infinity;
    }
    const f = bTime === aTime ? 0 : Math.max(0, Math.min(1, (time - aTime) / (bTime - aTime)));
    return time + Math.hypot(ax + (bx - ax) * f - receiverX,
      ay + (by - ay) * f - receiverY) / c - receivedAt;
  }
  function sampleAt(time) {
    if (!history.length || time < timeAt(0) - 1e-9 || time > timeAt(-1) + 1e-9) return null;
    let lo = 0, hi = history.length - 1;
    while (lo + 1 < hi) { const mid = (lo + hi) >>> 1; if (timeAt(mid) <= time) lo = mid; else hi = mid; }
    const a = position(lo), b = position(hi), ab = blocks.get(Math.floor(a / BLOCK)), bb = blocks.get(Math.floor(b / BLOCK));
    const ao = a % BLOCK * FIELDS.length, bo = b % BLOCK * FIELDS.length;
    const ar = ab.rows[a % BLOCK], br = bb.rows[b % BLOCK];
    const aTime = scalar(ar, ab.values, ao, 0), bTime = scalar(br, bb.values, bo, 0);
    if ((scalar(ar, ab.values, ao, 5) ?? 0) !== (scalar(br, bb.values, bo, 5) ?? 0) ||
        (scalar(ar, ab.values, ao, 6) ?? 0) !== (scalar(br, bb.values, bo, 6) ?? 0)) {
      const endpoint = time >= bTime - 1e-12 ? hi : time <= aTime + 1e-12 ? lo : undefined;
      return endpoint === undefined ? null : { ...at(endpoint), time };
    }
    const f = bTime === aTime ? 0 : Math.max(0, Math.min(1, (time - aTime) / (bTime - aTime)));
    const out = at(f >= 1 - 1e-12 ? hi : lo);
    out.time = time;
    for (let field = 1; field <= 4; field++) {
      const x = scalar(ar, ab.values, ao, field), y = scalar(br, bb.values, bo, field);
      out[FIELDS[field]] = x + (y - x) * f;
    }
    return out;
  }
  function retardedSample(receiver, receivedAt, c) {
    if (!history.length) return null;
    const a = position(0), b = position(-1), ab = blocks.get(Math.floor(a / BLOCK)), bb = blocks.get(Math.floor(b / BLOCK));
    const ao = a % BLOCK * FIELDS.length, bo = b % BLOCK * FIELDS.length;
    const ar = ab.rows[a % BLOCK], br = bb.rows[b % BLOCK], layer = scalar(ar, ab.values, ao, 5) ?? 0;
    if (layer !== (scalar(br, bb.values, bo, 5) ?? 0) ||
        (scalar(ar, ab.values, ao, 6) ?? 0) !== (scalar(br, bb.values, bo, 6) ?? 0)) return undefined;
    if (layer !== (receiver.layer ?? 0)) return null;
    if (quadratic && segmentBoundsDirty && (!regular || maxSpeed2 >= c * c)) rebuildSegmentBounds();
    if (quadratic && regular && maxSpeed2 < c * c && history.length > 1) {
      const result = quadraticSample(receiver, receivedAt, c);
      if (result !== undefined) return result;
    }
    let lo = scalar(ar, ab.values, ao, 0), hi = Math.min(receivedAt, scalar(br, bb.values, bo, 0));
    const x = receiver.x, y = receiver.y;
    if (hi < lo || lightConeResidual(lo, x, y, receivedAt, c) > 1e-8 ||
        lightConeResidual(hi, x, y, receivedAt, c) < -1e-8) return null;
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2;
      if (lightConeResidual(mid, x, y, receivedAt, c) > 0) hi = mid; else lo = mid;
    }
    const time = (lo + hi) / 2, sample = sampleAt(time) || {};
    sample.epoch = time; sample.delay = receivedAt - time;
    sample.residual = lightConeResidual(time, x, y, receivedAt, c);
    return sample;
  }
  function rebuildSegmentBounds() {
    ordered = regular = true; maxSpeed2 = 0; segmentBoundsDirty = false; residualBracket.valid = false;
    for (let i = 1; i < history.length; i++) {
      const a = position(i - 1), b = position(i), ab = blocks.get(Math.floor(a / BLOCK)), bb = blocks.get(Math.floor(b / BLOCK)),
        ao = a % BLOCK * FIELDS.length, bo = b % BLOCK * FIELDS.length, ar = ab.rows[a % BLOCK], br = bb.rows[b % BLOCK],
        dt = scalar(br, bb.values, bo, 0) - scalar(ar, ab.values, ao, 0);
      if (dt < 0) ordered = false;
      if (!(dt > 0) || (scalar(ar, ab.values, ao, 5) ?? 0) !== (scalar(br, bb.values, bo, 5) ?? 0) ||
          (scalar(ar, ab.values, ao, 6) ?? 0) !== (scalar(br, bb.values, bo, 6) ?? 0)) regular = false;
      if (dt > 0) maxSpeed2 = Math.max(maxSpeed2,
        ((scalar(br, bb.values, bo, 1) - scalar(ar, ab.values, ao, 1)) ** 2 +
          (scalar(br, bb.values, bo, 2) - scalar(ar, ab.values, ao, 2)) ** 2) / (dt * dt));
    }
  }
  function quadraticSample(receiver, receivedAt, c) {
    let lo = 0, hi = history.length - 1;
    const residualAt = index => {
      const pos = position(index), block = blocks.get(Math.floor(pos / BLOCK)), offset = pos % BLOCK * FIELDS.length;
      return block.values[offset] + Math.hypot(block.values[offset + 1] - receiver.x,
        block.values[offset + 2] - receiver.y) / c - receivedAt;
    };
    if (receivedAt < timeAt(0) || residualAt(lo) > 1e-8 || residualAt(hi) < -1e-8) return null;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (residualAt(mid) <= 0) lo = mid; else hi = mid;
    }
    const pos = position(lo), next = position(hi), block = blocks.get(Math.floor(pos / BLOCK)),
      tail = blocks.get(Math.floor(next / BLOCK)), offset = pos % BLOCK * FIELDS.length, no = next % BLOCK * FIELDS.length;
    // Coefficients belong to the segment, never to a receiver or its query epoch.
    const start = block.values[offset], finish = tail.values[no],
      ax = block.values[offset + 1], ay = block.values[offset + 2], bx = tail.values[no + 1], by = tail.values[no + 2];
    const coefficients = block.coefficients, slot = pos % BLOCK * 3;
    if (!coefficients[slot]) {
      coefficients[slot] = 1;
      coefficients[slot + 1] = (bx - ax) / (finish - start);
      coefficients[slot + 2] = (by - ay) / (finish - start);
    }
    const vx = coefficients[slot + 1], vy = coefficients[slot + 2], a = c * c - vx * vx - vy * vy;
    if (!(a > 0)) return undefined;
    const dt = receivedAt - start, rx = ax + vx * dt - receiver.x, ry = ay + vy * dt - receiver.y,
      b = rx * vx + ry * vy, distance2 = rx * rx + ry * ry, discriminant = Math.sqrt(b * b + a * distance2);
    const delay = b >= 0 ? distance2 / (discriminant + b) : (discriminant - b) / a;
    const time = receivedAt - (distance2 === 0 ? 0 : delay);
    if (!Number.isFinite(time) || time < start || time > finish || time > receivedAt) return undefined;
    const sample = sampleAt(time);
    sample.epoch = time; sample.delay = receivedAt - time;
    sample.residual = time + Math.hypot(sample.x - receiver.x, sample.y - receiver.y) / c - receivedAt;
    return sample;
  }
  const history = {
    ordinaryHistoryVersion: 1,
    trajectoryHistory: quadratic,
    supportsLayer: layer => layers.has(layer ?? 0),
    sameKinematics(point) {
      const pos = position(-1);
      if (pos === undefined) return false;
      const block = blocks.get(Math.floor(pos / BLOCK)), offset = pos % BLOCK * FIELDS.length;
      for (let i = 0; i < FIELDS.length; i++) if (!Object.is(block.values[offset + i], point[FIELDS[i]])) return false;
      return true;
    },
    samePose(point) {
      const pos = position(-1);
      if (pos === undefined) return false;
      const block = blocks.get(Math.floor(pos / BLOCK)), offset = pos % BLOCK * FIELDS.length;
      for (let i = 1; i < FIELDS.length; i++) if (!Object.is(block.values[offset + i], point[FIELDS[i]])) return false;
      return true;
    },
    get length() { return end - first; },
    at, timeAt,
    kinematicsAt, lightConeResidual, sampleAt, retardedSample,
    append(point) { write(end, point); end++; },
    replaceTail(point) { if (end === first) throw new Error("Cannot replace an empty ordinary history."); write(end - 1, point); },
    retainFrom(epoch) {
      residualBracket.valid = false; residualFirst = residualLast = undefined;
      let cut = first;
      while (cut + 1 < end && timeAt(cut + 1 - first) < epoch) cut++;
      for (let index = first; index < cut; index++) blocks.get(Math.floor(index / BLOCK)).rows[index % BLOCK] = undefined;
      if (first !== cut) segmentBoundsDirty = true;
      first = cut;
      for (const id of blocks.keys()) if (id < Math.floor(first / BLOCK)) blocks.delete(id);
    },
    toArray() { return Array.from({ length: end - first }, (_, i) => at(i)); },
    // Largest retained Math.hypot(x, y) (NaN if any is NaN), read without materializing points.
    maxRadius() {
      if (radiusFirst === first && radiusEnd === end) return radius;
      let value = -Infinity;
      for (let pos = first; pos < end; pos++) {
        const block = blocks.get(Math.floor(pos / BLOCK)), slot = pos % BLOCK, offset = slot * FIELDS.length;
        value = Math.max(value, Math.hypot(scalar(block.rows[slot], block.values, offset, 1),
          scalar(block.rows[slot], block.values, offset, 2)));
      }
      radiusFirst = first; radiusEnd = end; radius = value;
      return value;
    },
    stats() { return { retainedFrom: -Infinity, samples: end - first }; },
  };
  for (const sample of samples) history.append(sample);
  return history;
}
function createTrajectory(samples = []) {
  return createHistory(samples, FIELDS, true);
}
function createHullHistory(samples = []) {
  const history = createHistory(samples, [...MODULE_FIELDS, "driveLevel"], true);
  history.hullHistory = true;
  return history;
}
function trajectorySample(trajectory, receiver, at, c) {
  const result = trajectory.retardedSample(receiver, at, c);
  if (result !== undefined) return result;
  let start = 0, latest = null;
  for (let i = 1; i <= trajectory.length; i++) {
    const first = trajectory.kinematicsAt(start), next = trajectory.kinematicsAt(i);
    if (next && next.layer === first.layer && next.segment === first.segment) continue;
    if ((first.layer ?? 0) === (receiver.layer ?? 0)) {
      const rows = [];
      for (let j = start; j < i; j++) rows.push(trajectory.kinematicsAt(j));
      const sample = createHistory(rows, FIELDS).retardedSample(receiver, at, c);
      if (sample && (!latest || sample.epoch > latest.epoch)) latest = sample;
    }
    start = i;
  }
  return latest;
}
const STATE_FIELDS = ["groupId", "team", "alive", "signature", "radius", "sensors", "deceptionGroups", "band",
  "driveOn", "shieldOn"];
function sameState(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) if (!Object.hasOwn(b, key) || !sameState(a[key], b[key])) return false;
  return true;
}
function moduleState(point) {
  const state = {};
  for (const key of STATE_FIELDS) if (point[key] !== undefined) state[key] = point[key];
  return state;
}
function moduleSample(state, pose) {
  if (!pose) return null;
  const sample = { ...state };
  for (const key of FIELDS) sample[key] = pose[key];
  for (const key of ["epoch", "delay", "residual"]) if (pose[key] !== undefined) sample[key] = pose[key];
  return sample;
}
function createModuleHistory(entries = []) {
  let spans = [], end = -Infinity, trajectories = new Set();
  let eligibilityDirty = true;
  const eligibility = new Map();
  function sameEligibility(a, b) {
    return a?.trajectory === b?.trajectory && a?.state.alive === b?.state.alive && a?.state.team === b?.state.team;
  }
  function indexEligibility() {
    eligibility.clear();
    for (let i = 0; i < spans.length; i++) {
      const span = spans[i];
      if (!span.state.alive) continue;
      let teams = eligibility.get(span.trajectory);
      if (!teams) eligibility.set(span.trajectory, teams = new Map());
      let intervals = teams.get(span.state.team);
      if (!intervals) teams.set(span.state.team, intervals = []);
      const until = spans[i + 1]?.time ?? Infinity, prior = intervals.at(-1);
      if (prior?.until === span.time) prior.until = until;
      else intervals.push({ time: span.time, until });
    }
    eligibilityDirty = false;
  }
  function spanIndex(time) {
    let lo = 0, hi = spans.length - 1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (spans[mid].time <= time) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
  function stateAt(time) {
    const hi = spans.length - 1;
    if (hi < 0 || time < spans[0].time - 1e-9 ||
        time > Math.max(end, spans[hi].trajectory.timeAt(-1)) + 1e-9) return null;
    return spans[spanIndex(time)];
  }
  function sampleOn(trajectory, pose) {
    const span = stateAt(pose.epoch ?? pose.time);
    return span?.trajectory === trajectory ? moduleSample(span.state, pose) : null;
  }
  function record(time, trajectory, state) {
    end = Math.max(end, time);
    trajectories.add(trajectory);
    const index = spans.length && time >= spans[0].time ? time >= spans.at(-1).time ? spans.length - 1 : spanIndex(time) : -1,
      previous = spans[index];
    if (previous?.trajectory === trajectory) {
      let unchanged = true;
      for (const key of STATE_FIELDS) if (!sameState(previous.state[key], state[key])) { unchanged = false; break; }
      if (unchanged) return;
    }
    const span = { time, trajectory, state: moduleState(state) };
    if (previous?.time === time && previous.trajectory === trajectory) {
      spans[index] = span;
      if (!sameEligibility(previous, span)) eligibilityDirty = true;
    } else if (index === spans.length - 1) {
      spans.push(span);
      if (!sameEligibility(previous, span)) eligibilityDirty = true;
    } else {
      spans.splice(index + 1, 0, span);
      eligibilityDirty = true;
    }
  }
  const history = {
    moduleHistoryVersion: 2,
    get length() { return spans.length; },
    get endTime() { return end; },
    get trajectories() { return trajectories; },
    entries: () => spans,
    restore(rows, until) {
      if (!Array.isArray(rows) || !(Number.isFinite(until) || !rows.length && until === -Infinity) ||
          rows.some((span, i) => !Number.isFinite(span?.time) || i > 0 && span.time < rows[i - 1].time ||
            !span.trajectory?.trajectoryHistory || !span.state || typeof span.state !== "object"))
        throw new Error("Invalid module history checkpoint.");
      spans = rows; end = until; trajectories = new Set(rows.map(span => span.trajectory));
      eligibilityDirty = true;
    },
    record, stateAt, sampleOn,
    eligible(trajectory, receivedAt, team) {
      if (eligibilityDirty) indexEligibility();
      const teams = eligibility.get(trajectory);
      if (!teams) return false;
      const firstTime = trajectory.timeAt(0);
      for (const [sourceTeam, intervals] of teams) {
        if (sourceTeam === team || intervals[0].time > receivedAt) continue;
        let lo = 0, hi = intervals.length - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (intervals[mid].time <= receivedAt) lo = mid; else hi = mid - 1;
        }
        if (Math.min(intervals[lo].until, end) >= firstTime) return true;
      }
      return false;
    },
    at(index) {
      if (index < 0) index += spans.length;
      const span = spans[index];
      return span ? moduleSample(span.state, span.trajectory.sampleAt(span.time)) : undefined;
    },
    sampleAt(time) {
      const span = stateAt(time), pose = span?.trajectory.sampleAt(time);
      return pose ? moduleSample(span.state, pose) : null;
    },
    retardedSample(receiver, at, c) {
      let latest = null;
      const visited = new Set();
      for (let i = spans.length - 1; i >= 0; i--) {
        const trajectory = spans[i].trajectory;
        if (visited.has(trajectory)) continue;
        visited.add(trajectory);
        const pose = trajectorySample(trajectory, receiver, at, c), sample = pose && sampleOn(trajectory, pose);
        if (sample && (!latest || sample.epoch > latest.epoch)) latest = sample;
      }
      return latest;
    },
    retainFrom(epoch) {
      let cut = 0;
      while (cut + 1 < spans.length && spans[cut + 1].time < epoch) cut++;
      if (cut) { spans.splice(0, cut); eligibilityDirty = true; }
      trajectories = new Set(spans.map(span => span.trajectory));
    },
    toArray: () => spans.map((_, i) => history.at(i)),
    stats: () => ({ retainedFrom: -Infinity, samples: spans.length }),
  };
  for (const entry of entries) history.record(entry.time, entry.trajectory, entry.state);
  return history;
}
function factorModules(samples) {
  const trajectories = new Map(), histories = new Map(), grouped = new Map();
  for (const [id, rows] of Object.entries(samples)) for (const point of rows) {
    const key = point.groupId ?? id;
    let epochs = grouped.get(key);
    if (!epochs) grouped.set(key, epochs = new Map());
    let poses = epochs.get(point.time);
    if (!poses) epochs.set(point.time, poses = []);
    if (!poses.some(pose => FIELDS.every(field => Object.is(pose[field], point[field])))) poses.push(point);
  }
  for (const [key, epochs] of grouped)
    trajectories.set(key, createTrajectory([...epochs.values()].flat().sort((a, b) => a.time - b.time)));
  for (const [id, rows] of Object.entries(samples)) {
    const history = createModuleHistory();
    for (const point of rows) history.record(point.time, trajectories.get(point.groupId ?? id), point);
    histories.set(id, history);
  }
  return { trajectories, histories };
}
return { createHistory, createTrajectory, createHullHistory, createModuleHistory, factorModules };
});
