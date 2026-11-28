(function (root, factory) {
  "use strict";
  // Owned histories copy scalars/top-level metadata. Nested metadata is borrowed
  // immutable evidence; raw arrays/views are instead revalidated on every call.
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SignalHistory = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const FIELDS = ["time", "x", "y", "vx", "vy", "layer", "segment"];
  const WIDTH = 9, BLOCK = 128, CHORD_MAX = 7, SPEED_MAX = 8;
  const owned = new WeakMap(), bits = new DataView(new ArrayBuffer(8));
  function fail(code, message, diagnostic) {
    const error = new RangeError(message);
    error.code = code;
    if (diagnostic) error.diagnostic = diagnostic;
    throw error;
  }
  function checked(point) {
    if (!point || !["time", "x", "y"].every(key => Number.isFinite(point[key])) ||
      !["vx", "vy"].every(key => Number.isFinite(point[key] ?? 0)) ||
      !["layer", "segment"].every(key => Number.isSafeInteger(point[key] ?? 0) && (point[key] ?? 0) >= 0))
      fail("invalid-sample", "History samples need finite kinematics and nonnegative integer layer/segment.");
    return point;
  }
  function source(input) {
    if (!input || !Number.isSafeInteger(input.length) || input.length < 0 ||
      (!Array.isArray(input) && typeof input.at !== "function"))
      fail("invalid-history", "Expected an array, indexed readonly view, or owned history.");
    const view = { length: input.length, at: Array.isArray(input) ? index => input[index] : index => input.at(index) };
    if ("numericKinematicsVersion" in Object(input)) {
      if (input.numericKinematicsVersion !== 1 || typeof input.scalarAt !== "function")
        fail("invalid-history", "Expected a version 1 numeric kinematics reader.");
      view.scalarAt = (index, field) => input.scalarAt(index, field);
    }
    return view;
  }
  function read(state, index, field) {
    if (state.view) return (state.view.scalarAt ? state.view.scalarAt(index, field) : state.view.at(index)[FIELDS[field]]) ?? 0;
    return state.blocks.get(Math.floor(index / BLOCK)).values[(index % BLOCK) * WIDTH + field];
  }
  function metadata(state, index) {
    return state.view ? state.view.at(index) : state.blocks.get(Math.floor(index / BLOCK)).metadata[index % BLOCK];
  }
  function maximum(state, index, field) {
    return state.blocks.get(Math.floor(index / BLOCK)).values[(index % BLOCK) * WIDTH + field];
  }
  function edgeSpeed(state, a, b) {
    const dt = read(state, b, 0) - read(state, a, 0);
    return dt ? Math.hypot(read(state, b, 1) - read(state, a, 1), read(state, b, 2) - read(state, a, 2)) / dt : 0;
  }
  function checkEdge(state, previous, point) {
    if (point.time < read(state, previous, 0)) fail("time-order", "Backwards time requires a new continuity segment.");
    if (point.time === read(state, previous, 0) &&
      (point.x !== read(state, previous, 1) || point.y !== read(state, previous, 2)))
      fail("discontinuous-duplicate", "Same-epoch displacement requires a new continuity segment.");
  }
  function getState(input) {
    if (owned.has(input)) return owned.get(input);
    const view = source(input), state = { view, spans: [], count: view.length, floor: -Infinity };
    let span;
    if (view.scalarAt) {
      for (let index = 0; index < view.length; index++) {
        const time = view.scalarAt(index, 0), x = view.scalarAt(index, 1), y = view.scalarAt(index, 2),
          vx = view.scalarAt(index, 3) ?? 0, vy = view.scalarAt(index, 4) ?? 0,
          layer = view.scalarAt(index, 5) ?? 0, segment = view.scalarAt(index, 6) ?? 0;
        if (!Number.isFinite(time) || !Number.isFinite(x) || !Number.isFinite(y) ||
            !Number.isFinite(vx) || !Number.isFinite(vy) || !Number.isSafeInteger(layer) || layer < 0 ||
            !Number.isSafeInteger(segment) || segment < 0)
          fail("invalid-sample", "History samples need finite kinematics and nonnegative integer layer/segment.");
        if (!span || span.layer !== layer || span.segment !== segment) {
          span = { start: index, end: index, layer, segment, chordMax: 0, speedMax: 0 };
          state.spans.push(span);
        } else {
          if (time < read(state, index - 1, 0)) fail("time-order", "Backwards time requires a new continuity segment.");
          if (time === read(state, index - 1, 0) &&
              (x !== read(state, index - 1, 1) || y !== read(state, index - 1, 2)))
            fail("discontinuous-duplicate", "Same-epoch displacement requires a new continuity segment.");
          span.end = index; span.chordMax = Math.max(span.chordMax, edgeSpeed(state, index - 1, index));
        }
        span.speedMax = Math.max(span.speedMax, Math.hypot(vx, vy));
      }
      return state;
    }
    for (let index = 0; index < view.length; index++) {
      const p = checked(view.at(index)), layer = p.layer ?? 0, segment = p.segment ?? 0;
      if (!span || span.layer !== layer || span.segment !== segment) {
        span = { start: index, end: index, layer, segment, chordMax: 0, speedMax: 0 };
        state.spans.push(span);
      } else {
        checkEdge(state, index - 1, p);
        span.end = index; span.chordMax = Math.max(span.chordMax, edgeSpeed(state, index - 1, index));
      }
      span.speedMax = Math.max(span.speedMax, Math.hypot(p.vx ?? 0, p.vy ?? 0));
    }
    return state;
  }
  function copyPoint(state, index) {
    if (!state.view) {
      const block = state.blocks.get(Math.floor(index / BLOCK)), slot = index % BLOCK,
        offset = slot * WIDTH, values = block.values;
      return { ...block.metadata[slot], time: values[offset], x: values[offset + 1], y: values[offset + 2],
        vx: values[offset + 3], vy: values[offset + 4], layer: values[offset + 5], segment: values[offset + 6] };
    }
    const result = { ...metadata(state, index) };
    for (let field = 0; field < FIELDS.length; field++) result[FIELDS[field]] = read(state, index, field);
    return result;
  }
  // Retention can leave physical gaps; logical indexing walks span descriptors.
  function indexAt(state, index) {
    if (!Number.isInteger(index)) return undefined;
    if (index < 0) index += state.count;
    if (index < 0 || index >= state.count) return undefined;
    for (const span of state.spans) {
      const length = span.end - span.start + 1;
      if (index < length) return span.start + index;
      index -= length;
    }
  }
  function createHistory(samples = []) {
    const input = source(samples);
    const state = { blocks: new Map(), spans: [], count: 0, next: 0, floor: -Infinity, metrics: {}, revision: 0 };
    let readRevision = -1;
    const readCache = new Map();
    function write(index, point, span) {
      const blockId = Math.floor(index / BLOCK);
      let block = state.blocks.get(blockId);
      if (!block) state.blocks.set(blockId, block = { values: new Float64Array(BLOCK * WIDTH), metadata: new Array(BLOCK), live: 0 });
      const slot = index % BLOCK, offset = slot * WIDTH;
      // Capture accessors in source order, without retaining delete-deoptimized metadata.
      const { time, x, y, vx, vy, layer, segment, ...emission } = { ...point };
      for (let field = 0; field < FIELDS.length; field++) {
        block.values[offset + field] = point[FIELDS[field]] ?? 0;
      }
      if (!block.metadata[slot]) block.live++;
      block.metadata[slot] = Object.freeze(emission);
      const previous = index > span.start ? index - 1 : -1;
      block.values[offset + CHORD_MAX] = Math.max(previous < 0 ? 0 : maximum(state, previous, CHORD_MAX),
        previous < 0 ? 0 : edgeSpeed(state, previous, index));
      block.values[offset + SPEED_MAX] = Math.max(previous < 0 ? 0 : maximum(state, previous, SPEED_MAX),
        Math.hypot(point.vx ?? 0, point.vy ?? 0));
      span.chordMax = block.values[offset + CHORD_MAX]; span.speedMax = block.values[offset + SPEED_MAX];
    }
    function append(point) {
      checked(point);
      let span = state.spans[state.spans.length - 1];
      if (span && span.end === state.next - 1 && span.layer === (point.layer ?? 0) && span.segment === (point.segment ?? 0)) {
        checkEdge(state, span.end, point);
      } else {
        span = { start: state.next, end: state.next, layer: point.layer ?? 0, segment: point.segment ?? 0 };
        state.spans.push(span);
      }
      span.end = state.next;
      write(state.next++, point, span); state.count++; state.revision++;
    }
    const api = Object.freeze({
      append,
      replaceTail(point) {
        checked(point);
        const span = state.spans[state.spans.length - 1];
        if (!span || point.time !== read(state, span.end, 0) || (point.layer ?? 0) !== span.layer ||
          (point.segment ?? 0) !== span.segment)
          fail("invalid-replacement", "Tail replacement must retain epoch, layer and segment.", {
            v: 1, kind: "history-tail-replacement", stage: "signal-history.replaceTail", index: state.count - 1,
            previous: span ? { time: read(state, span.end, 0), layer: span.layer, segment: span.segment } : null,
            requested: { time: point.time, layer: point.layer ?? 0, segment: point.segment ?? 0 },
          });
        if (span.end > span.start) checkEdge(state, span.end - 1, point);
        write(span.end, point, span); state.revision++;
      },
      extendTail(point) {
        checked(point);
        const span = state.spans[state.spans.length - 1];
        if (!span || span.end === span.start || point.time < read(state, span.end, 0) ||
          (point.layer ?? 0) !== span.layer || (point.segment ?? 0) !== span.segment)
          fail("invalid-extension", "Tail extension needs a predecessor, a nondecreasing epoch, and unchanged layer/segment.");
        // The owner must prove this tail is unpublished and coalescing preserves
        // trajectory and emission semantics; publication state is not numeric data.
        checkEdge(state, span.end - 1, point);
        write(span.end, point, span); state.revision++;
      },
      rewriteTailAfter(epoch, samples) {
        if (!Number.isFinite(epoch) || epoch < state.floor)
          fail("invalid-rewrite", "Rewrite epoch must be finite and within retained coverage.");
        let cutSpan = state.spans.length, cutIndex = state.next;
        for (let index = 0; index < state.spans.length; index++) {
          const span = state.spans[index];
          if (cutSpan < state.spans.length) {
            if (read(state, span.start, 0) <= epoch)
              fail("invalid-rewrite", "Points after the rewrite cutoff must form a suffix.");
          } else if (read(state, span.end, 0) > epoch) {
            let lo = span.start, hi = span.end + 1;
            while (lo < hi) {
              const mid = lo + Math.floor((hi - lo) / 2);
              if (read(state, mid, 0) <= epoch) lo = mid + 1; else hi = mid;
            }
            cutSpan = index; cutIndex = lo;
          }
        }
        const partial = cutSpan < state.spans.length && cutIndex > state.spans[cutSpan].start;
        const keepSpans = cutSpan + (partial ? 1 : 0);
        const previousSpan = keepSpans ? state.spans[keepSpans - 1] : null;
        const previousIndex = partial ? cutIndex - 1 : previousSpan?.end;
        let previous = previousSpan ? {
          time: read(state, previousIndex, 0), x: read(state, previousIndex, 1), y: read(state, previousIndex, 2),
          layer: previousSpan.layer, segment: previousSpan.segment,
        } : null;
        const replacement = [], input = source(samples);
        for (let index = 0; index < input.length; index++) {
          const point = { ...checked(input.at(index)) };
          if (point.time < epoch || (previous && point.time < previous.time))
            fail("invalid-rewrite", "Replacement points must be sorted and at or after the rewrite epoch.");
          if (previous && point.time === previous.time && (point.layer ?? 0) === (previous.layer ?? 0) &&
            (point.segment ?? 0) === (previous.segment ?? 0) && (point.x !== previous.x || point.y !== previous.y))
            fail("discontinuous-duplicate", "Same-epoch displacement requires a new continuity segment.");
          replacement.push(point); previous = point;
        }
        // The owner controls publication phases: an appended cutoff duplicate
        // preserves old records but changes right-continuous metadata at that epoch.
        // Validate the small replacement first, then release just its old suffix.
        let removedSamples = 0;
        for (let index = cutSpan; index < state.spans.length; index++) {
          const span = state.spans[index], start = index === cutSpan ? cutIndex : span.start;
          for (let point = start; point <= span.end; point++) {
            const blockId = Math.floor(point / BLOCK), block = state.blocks.get(blockId);
            block.metadata[point % BLOCK] = undefined;
            if (!--block.live) state.blocks.delete(blockId);
            removedSamples++;
          }
        }
        if (partial) {
          previousSpan.end = cutIndex - 1;
          previousSpan.chordMax = maximum(state, previousSpan.end, CHORD_MAX);
          previousSpan.speedMax = maximum(state, previousSpan.end, SPEED_MAX);
        }
        state.spans.length = keepSpans;
        state.count -= removedSamples;
        state.next = previousSpan ? previousSpan.end + 1 : 0;
        state.revision++;
        for (const point of replacement) append(point);
        return { removedSamples, appendedSamples: replacement.length };
      },
      retainFrom(epoch, { stepState = false } = {}) {
        if (!Number.isFinite(epoch) || epoch < state.floor) fail("invalid-retention", "Retention floor must be finite and monotone.");
        const changedFloor = state.floor !== epoch || !!state.stepState !== stepState;
        state.floor = epoch;
        state.stepState = stepState;
        let predecessor;
        if (stepState && state.count) {
          let lo = 0, hi = state.count;
          while (lo < hi) {
            const middle = lo + Math.floor((hi - lo) / 2);
            if (read(state, indexAt(state, middle), 0) <= epoch) lo = middle + 1; else hi = middle;
          }
          predecessor = indexAt(state, Math.max(0, lo - 1));
        }
        const retained = [];
        let droppedSamples = 0, droppedSpans = 0;
        for (const span of state.spans) {
          let keep = span.end + 1;
          if (stepState) keep = Math.min(span.end + 1, Math.max(span.start, predecessor ?? span.start));
          else if (read(state, span.end, 0) >= epoch) {
            let lo = span.start, hi = span.end;
            while (lo < hi) {
              const mid = lo + Math.floor((hi - lo) / 2);
              if (read(state, mid, 0) < epoch) lo = mid + 1; else hi = mid;
            }
            keep = Math.max(span.start, lo - 1);
          }
          for (let index = span.start; index < keep; index++) {
            const blockId = Math.floor(index / BLOCK), block = state.blocks.get(blockId);
            block.metadata[index % BLOCK] = undefined;
            if (!--block.live) state.blocks.delete(blockId);
            droppedSamples++;
          }
          if (keep > span.end) { droppedSpans++; continue; }
          // Appends and tail edits already maintain maxima until this span loses a prefix.
          if (keep > span.start) {
            let chordMax = 0, speedMax = 0;
            for (let index = keep; index <= span.end; index++) {
              if (index > keep) chordMax = Math.max(chordMax, edgeSpeed(state, index - 1, index));
              speedMax = Math.max(speedMax, Math.hypot(read(state, index, 3), read(state, index, 4)));
              const block = state.blocks.get(Math.floor(index / BLOCK)), offset = index % BLOCK * WIDTH;
              block.values[offset + CHORD_MAX] = chordMax; block.values[offset + SPEED_MAX] = speedMax;
            }
            span.chordMax = chordMax; span.speedMax = speedMax;
          }
          span.start = keep;
          retained.push(span);
        }
        state.spans = retained; state.count -= droppedSamples;
        if (changedFloor || droppedSamples) state.revision++;
        return { droppedSamples, droppedSpans };
      },
      at(index) {
        const slot = indexAt(state, index);
        return slot === undefined ? undefined : Object.freeze(copyPoint(state, slot));
      },
      cachedAt(index) {
        const slot = indexAt(state, index);
        if (slot === undefined) return undefined;
        if (readRevision !== state.revision) { readCache.clear(); readRevision = state.revision; }
        if (!readCache.has(slot)) {
          if (readCache.size === 2) readCache.delete(readCache.keys().next().value);
          readCache.set(slot, Object.freeze(copyPoint(state, slot)));
        }
        return readCache.get(slot);
      },
      timeAt(index) {
        const slot = indexAt(state, index);
        return slot === undefined ? undefined : read(state, slot, 0);
      },
      kinematicsAt(index) {
        const slot = indexAt(state, index);
        if (slot === undefined) return undefined;
        const point = {};
        for (let field = 0; field < FIELDS.length; field++) point[FIELDS[field]] = read(state, slot, field);
        return point;
      },
      sampleKinematics(time) { return sampleKinematics(api, time); },
      toArray() {
        const out = [];
        for (const span of state.spans) for (let index = span.start; index <= span.end; index++)
          out.push(Object.freeze(copyPoint(state, index)));
        return Object.freeze(out);
      },
      stats() {
        return { ...state.metrics, samples: state.count, spans: state.spans.length,
          numericBytes: state.blocks.size * BLOCK * WIDTH * 8, metadataRecords: state.count, retainedFrom: state.floor,
          ...(state.stepState ? { stepState: true } : {}) };
      },
      storage() {
        return { samples: state.count, spans: state.spans.length,
          numericBytes: state.blocks.size * BLOCK * WIDTH * Float64Array.BYTES_PER_ELEMENT,
          metadataRecords: state.count };
      },
      get length() { return state.count; },
      get revision() { return state.revision; },
    });
    owned.set(api, state);
    for (let index = 0; index < input.length; index++) append(input.at(index));
    return api;
  }
  function count(context, key, amount = 1) {
    if (context.state.metrics) context.state.metrics[key] = (context.state.metrics[key] || 0) + amount;
    if (context.stats && context.stats !== context.state.metrics) context.stats[key] = (context.stats[key] || 0) + amount;
  }
  function locate(state, span, time, context) {
    if (context) count(context, "historySearches");
    let lo = span.start, hi = span.end + 1;
    while (lo < hi) {
      if (context) count(context, "historyComparisons");
      const mid = lo + Math.floor((hi - lo) / 2);
      if (read(state, mid, 0) <= time) lo = mid + 1; else hi = mid;
    }
    const a = Math.max(span.start, lo - 1), b = Math.min(span.end, lo);
    const dt = read(state, b, 0) - read(state, a, 0);
    return { a, b, f: dt ? Math.max(0, Math.min(1, (time - read(state, a, 0)) / dt)) : 0 };
  }
  function position(state, edge) {
    const x = read(state, edge.a, 1), y = read(state, edge.a, 2);
    return { x: x + (read(state, edge.b, 1) - x) * edge.f, y: y + (read(state, edge.b, 2) - y) * edge.f };
  }
  function materialize(state, span, time, context, knownEdge) {
    const edge = knownEdge || locate(state, span, time, context), out = { ...metadata(state, edge.a), time };
    for (let field = 1; field <= 4; field++) {
      const a = read(state, edge.a, field);
      out[FIELDS[field]] = a + (read(state, edge.b, field) - a) * edge.f;
    }
    out.layer = span.layer; out.segment = span.segment;
    return out;
  }
  function sampleHistory(input, time) {
    if (!Number.isFinite(time)) fail("invalid-epoch", "Epoch must be finite.");
    const state = getState(input);
    if (time < state.floor) return null;
    for (const span of state.spans)
      if (time >= read(state, span.start, 0) && time <= read(state, span.end, 0)) return materialize(state, span, time);
    return null;
  }
  function sampleKinematics(input, time) {
    if (!Number.isFinite(time)) fail("invalid-epoch", "Epoch must be finite.");
    const state = owned.get(input);
    if (!state) {
      const point = sampleHistory(input, time);
      return point && Object.fromEntries(FIELDS.map(field => [field, point[field] ?? 0]));
    }
    if (time < state.floor) return null;
    for (const span of state.spans) {
      if (time < read(state, span.start, 0) || time > read(state, span.end, 0)) continue;
      const edge = locate(state, span, time), point = { time };
      for (let field = 1; field <= 4; field++) {
        const a = read(state, edge.a, field);
        point[FIELDS[field]] = a + (read(state, edge.b, field) - a) * edge.f;
      }
      point.layer = span.layer; point.segment = span.segment;
      return point;
    }
    return null;
  }
  function nextDown(value) {
    if (value === 0) return -Number.MIN_VALUE;
    bits.setFloat64(0, value, false);
    let high = bits.getUint32(0, false), low = bits.getUint32(4, false);
    if (value > 0) {
      if (low === 0) { high--; low = 0xffffffff; } else low--;
    } else {
      low = (low + 1) >>> 0;
      if (low === 0) high++;
    }
    bits.setUint32(0, high, false); bits.setUint32(4, low, false);
    return bits.getFloat64(0, false);
  }
  function solveRetarded(input, receiver, receivedAt, c, { tail = "closed", fallback = "none", stats } = {}) {
    let state;
    try { state = getState(input); } catch (error) {
      if (!error.code) throw error;
      if (stats) { stats.queries = (stats.queries || 0) + 1; stats.unsupported = (stats.unsupported || 0) + 1; }
      return { kind: "unsupported", reason: error.code };
    }
    const context = { state, stats };
    count(context, "queries");
    if (state.view) count(context, "validationSamples", state.count);
    function unsupported(reason, spanIndex, edgeIndex) {
      count(context, "unsupported");
      return { kind: "unsupported", reason, ...(spanIndex === undefined ? {} : { spanIndex }),
        ...(edgeIndex === undefined ? {} : { edgeIndex }) };
    }
    function need(direction, epoch, reason) {
      count(context, "needHistory");
      return { kind: "need-history", direction, epoch, reason };
    }
    if (!receiver || !Number.isFinite(receiver.x) || !Number.isFinite(receiver.y) ||
      !Number.isFinite(receivedAt) || !Number.isFinite(c) || c <= 0 ||
      !Number.isFinite(receiver.vx ?? 0) || !Number.isFinite(receiver.vy ?? 0) ||
      !Number.isSafeInteger(receiver.layer ?? 0) || (receiver.layer ?? 0) < 0)
      return unsupported("invalid-input");
    if (!["closed", "open"].includes(tail) || !["none", "bracket"].includes(fallback))
      return unsupported("invalid-options");
    if (Math.hypot(receiver.vx ?? 0, receiver.vy ?? 0) >= c) return unsupported("receiver-not-subluminal");
    if (receivedAt < state.floor) return need("past", state.floor, "retained-head");
    if (!state.spans.length) return tail === "open" ? need("future", Number.isFinite(state.floor) ? state.floor : receivedAt, "open-tail") :
      { kind: "none", reason: "empty" };
    let best = null, pending = null, matched = false;
    const current = state.spans[state.spans.length - 1], horizon = read(state, current.end, 0);
    if (tail === "open" && current.layer !== (receiver.layer ?? 0) && receivedAt > horizon)
      pending = { direction: "future", epoch: horizon, reason: "open-tail" };
    for (let spanIndex = 0; spanIndex < state.spans.length; spanIndex++) {
      const span = state.spans[spanIndex];
      if (span.layer !== (receiver.layer ?? 0)) continue;
      matched = true; count(context, "spansVisited");
      if (!(span.chordMax < c) || !(span.speedMax < c)) return unsupported("source-not-subluminal", spanIndex);
      const first = read(state, span.start, 0), last = read(state, span.end, 0);
      const lowTime = Math.max(first, state.floor), highTime = Math.min(last, receivedAt);
      if (highTime < lowTime) continue;
      const residualAt = time => {
        count(context, "positionEvaluations");
        const endpoint = time === first ? span.start : time === last ? span.end : -1;
        const p = endpoint < 0 ? position(state, locate(state, span, time, context)) :
          { x: read(state, endpoint, 1), y: read(state, endpoint, 2) };
        return Math.hypot(p.x - receiver.x, p.y - receiver.y) / c - (receivedAt - time);
      };
      const pointResidual = index => {
        count(context, "positionEvaluations");
        return Math.hypot(read(state, index, 1) - receiver.x, read(state, index, 2) - receiver.y) / c -
          (receivedAt - read(state, index, 0));
      };
      const lowResidual = residualAt(lowTime);
      // At the receive epoch the residual is a nonnegative range. The edge
      // search will evaluate it if needed, without a second temporal lookup.
      const highResidual = highTime === lowTime ? lowResidual :
        highTime === receivedAt && highTime < last ? 1 : residualAt(highTime);
      if (![lowResidual, highResidual].every(Number.isFinite)) return unsupported("numeric-overflow", spanIndex);
      if (lowResidual > 0) {
        if (state.floor > first && pending?.direction !== "future")
          pending = { direction: "past", epoch: state.floor, reason: "retained-head" };
        continue;
      }
      if (highResidual < 0) {
        if (tail === "open" && spanIndex === state.spans.length - 1)
          pending = { direction: "future", epoch: last, reason: "open-tail" };
        continue;
      }
      let time, method = "endpoint", edgeIndex = 0, lo = lowTime, hi = highTime, evaluate = residualAt, knownEdge;
      if (lowResidual === 0) time = lowTime;
      else if (highResidual === 0) time = highTime;
      else {
        let left = span.start, right = span.end;
        while (left < right) {
          const mid = left + Math.floor((right - left) / 2);
          count(context, "bracketComparisons");
          count(context, "historyComparisons");
          if (pointResidual(mid) < 0) left = mid + 1; else right = mid;
        }
        const b = left, a = Math.max(span.start, b - 1);
        edgeIndex = a - span.start;
        lo = Math.max(lowTime, read(state, a, 0)); hi = Math.min(highTime, read(state, b, 0));
        const aTime = read(state, a, 0), bTime = read(state, b, 0), dt = bTime - aTime;
        const ax = read(state, a, 1), ay = read(state, a, 2);
        const dx = read(state, b, 1) - ax, dy = read(state, b, 2) - ay, vx = dx / dt, vy = dy / dt;
        const edgePosition = time => {
          const f = (time - aTime) / dt;
          return { x: ax + dx * f, y: ay + dy * f };
        };
        evaluate = time => {
          count(context, "positionEvaluations");
          const at = edgePosition(time);
          return Math.hypot(at.x - receiver.x, at.y - receiver.y) / c - (receivedAt - time);
        };
        const p = edgePosition(hi);
        const rx = p.x - receiver.x, ry = p.y - receiver.y, range = Math.hypot(rx, ry);
        const age = receivedAt - hi, q = range / c, scale = Math.max(q, age);
        const beta = Math.hypot(vx, vy) / c, aa = (1 - beta) * (1 + beta);
        const qn = q / scale, an = age / scale;
        const d = an + qn * (range ? rx / range * (vx / c) + ry / range * (vy / c) : 0);
        const g = (qn - an) * (qn + an), radical = Math.sqrt(d * d + aa * g);
        const delta = scale === 0 ? 0 : scale * (d >= 0 ? g / (radical + d) : (radical - d) / aa);
        time = hi - delta; method = "analytic"; count(context, "analyticSolves");
        const tolerance = Math.max(1e-11, 8 * Number.EPSILON * Math.max(1, Math.abs(receivedAt), Math.abs(lo), Math.abs(hi)));
        let residual = Number.isFinite(time) && time >= lo - tolerance && time <= hi + tolerance ?
          evaluate(time = Math.max(lo, Math.min(hi, time))) : Infinity;
        // Return the causal side of the representable root, never a future-arriving sample.
        if (residual > 0 && residual <= tolerance) {
          const at = edgePosition(time), dx = at.x - receiver.x, dy = at.y - receiver.y;
          const distance = Math.hypot(dx, dy), derivative = 1 + (distance ? dx / distance * vx / c + dy / distance * vy / c : 0);
          time = Math.max(lo, nextDown(time - residual / derivative));
          residual = evaluate(time);
          for (let step = 0; step < 4 && residual > 0 && time > lo; step++) residual = evaluate(time = Math.max(lo, nextDown(time)));
        }
        if (!Number.isFinite(residual) || residual > 0 || Math.abs(residual) > tolerance || time < lo || time > hi) {
          if (fallback !== "bracket") return unsupported("numeric-residual", spanIndex, edgeIndex);
          method = "bracket-fallback"; count(context, "fallbackSolves");
          for (let iteration = 0; iteration < 64; iteration++) {
            const mid = lo + (hi - lo) / 2;
            if (mid === lo || mid === hi) break;
            count(context, "fallbackIterations");
            if (evaluate(mid) > 0) hi = mid; else lo = mid;
          }
          time = lo;
          const residual = evaluate(time);
          if (!Number.isFinite(residual) || residual > 0 || Math.abs(residual) > tolerance)
            return unsupported("fallback-residual", spanIndex, edgeIndex);
        }
        if (time > aTime && time < bTime) knownEdge = { a, b, f: (time - aTime) / dt };
      }
      if (!knownEdge) {
        knownEdge = locate(state, span, time, context);
        edgeIndex = knownEdge.a - span.start;
      }
      if (!best || time > best.time) best = { time, method, spanIndex, edgeIndex, span, knownEdge, residual: evaluate(time) };
    }
    if (pending && !(pending.direction === "past" && best && best.time >= state.floor))
      return need(pending.direction, pending.epoch, pending.reason);
    if (!best) return { kind: "none", reason: matched ? "no-causal-root" : "wrong-layer" };
    count(context, "materializations");
    const sample = materialize(state, best.span, best.time, context, best.knownEdge);
    sample.epoch = best.time; sample.delay = receivedAt - best.time; sample.residual = best.residual;
    return { kind: "sample", sample, method: best.method, spanIndex: best.spanIndex, edgeIndex: best.edgeIndex };
  }
  function validatePropagation(mode) {
    if (mode !== undefined && mode !== "finite-v1" && mode !== "instant-v1")
      throw new Error("signalPropagation must be finite-v1 or instant-v1.");
  }
  function solveInstant(input, receiver, receivedAt, { tail = "closed" } = {}) {
    if (!Number.isFinite(receivedAt) || !Number.isSafeInteger(receiver.layer ?? 0) || (receiver.layer ?? 0) < 0 ||
        ![receiver.x, receiver.y, receiver.vx ?? 0, receiver.vy ?? 0].every(Number.isFinite))
      fail("invalid-epoch", "Instant sampling needs finite receiver kinematics, an epoch and nonnegative integer layer.");
    const view = source(input), state = owned.get(input);
    const floor = state?.floor ?? (typeof input.stats === "function" ? input.stats().retainedFrom : -Infinity);
    if (receivedAt < floor)
      return { kind: "need-history", direction: "past", epoch: receivedAt, reason: "instant-before-floor" };
    const timeAt = index => {
      const time = typeof input.timeAt === "function" ? input.timeAt(index) :
        view.scalarAt ? view.scalarAt(index, 0) : view.at(index).time;
      if (!Number.isFinite(time)) fail("invalid-sample", "Instant source epochs must be finite.");
      return time;
    };
    if (tail === "open" && (!view.length || timeAt(view.length - 1) < receivedAt))
      return { kind: "need-history", direction: "future", epoch: receivedAt, reason: "instant-source-prefix" };
    if (!view.length || timeAt(0) > receivedAt || timeAt(view.length - 1) < receivedAt)
      return { kind: "none", reason: "no-same-epoch-source" };
    // Trusted appenders own historical ordering. Only the sampled bracket is
    // validated here: no retarded cone or whole-history validation is needed.
    let lo = 0, hi = view.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      if (timeAt(mid) <= receivedAt) lo = mid + 1; else hi = mid;
    }
    const a = checked(view.at(Math.max(0, lo - 1)));
    const b = a.time === receivedAt ? a : checked(view.at(Math.min(view.length - 1, lo)));
    if (b.time < a.time) fail("time-order", "Instant sampling needs an ordered current bracket.");
    if ((a.layer ?? 0) !== (b.layer ?? 0) || (a.segment ?? 0) !== (b.segment ?? 0) ||
        (a.layer ?? 0) !== (receiver.layer ?? 0)) return { kind: "none", reason: "no-same-epoch-source" };
    const f = b.time === a.time ? 0 : (receivedAt - a.time) / (b.time - a.time);
    const point = { ...a, time: receivedAt, epoch: receivedAt, delay: 0, residual: 0 };
    for (const key of ["x", "y", "vx", "vy"]) point[key] = (a[key] ?? 0) + ((b[key] ?? 0) - (a[key] ?? 0)) * f;
    return { kind: "sample", sample: point, method: "instant-v1" };
  }
  return Object.freeze({ createHistory, sampleHistory, sampleKinematics, solveRetarded, solveInstant, validatePropagation });
});
