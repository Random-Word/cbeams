(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FleetContactBubbles = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const JOIN = 150000, DROP = 180000;
  const scratch = new WeakMap(), detachedHistory = new WeakMap();
  const side = hull => hull.side ?? hull.team;
  const surviving = m => m.hp > 0;
  const live = hull => hull.alive !== false && hull.deployed !== false &&
    (hull.inventory || hull.modules || []).some(surviving);
  function root(parent, i) {
    while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
    return i;
  }
  function create() {
    return { ids: [], edges: [], groups: [], membership: [], sequences: [], nextId: 1, tick: -1 };
  }
  // Retain hysteresis; rebind each group to the caller's private receiver
  // roots on first settlement, without importing any other receiver's picture.
  function detach(state) {
    const table = { ids: [...state.ids], edges: state.edges.map(row => [...row]),
      groups: state.groups.map(({ id, root, side, members }) => ({ id, root, side, members: [...members] })),
      membership: [...state.membership], sequences: [...state.sequences],
      ...(state.origins ? { origins: [...state.origins] } : {}), nextId: state.nextId, tick: state.tick };
    const history = scratch.get(state) ?? detachedHistory.get(state);
    if (history) detachedHistory.set(table, { layers: history.layers.slice(), segments: history.segments.slice(),
      status: history.status.slice(), sourceCount: history.sourceCount });
    return table;
  }
  function copy(value, seen = new Map(), borrow) {
    if (!value || typeof value !== "object") return value;
    if (borrow?.(value)) return value;
    if (seen.has(value)) return seen.get(value);
    const result = value instanceof Map ? new Map() : Array.isArray(value) ? [] : {};
    seen.set(value, result);
    if (value instanceof Map) for (const [k, v] of value) result.set(k, copy(v, seen, borrow));
    else for (const key of Object.keys(value)) result[key] = copy(value[key], seen, borrow);
    return result;
  }
  function settle(state, hulls, at, { make = () => ({}), merge = pictures => pictures[0], bind = () => {}, release = () => {},
    copyPicture = copy } = {}) {
    let work = scratch.get(state), changed = false, rebind = false;
    let indexed = work?.sourceCount === hulls.length;
    if (indexed) for (const h of hulls) if (!work.index.has(h.id)) { indexed = false; break; }
    if (!indexed) {
      const sorted = hulls.slice().sort((a, b) => a.id.localeCompare(b.id));
      for (const hull of sorted) if (!state.ids.includes(hull.id)) {
        state.ids.push(hull.id); state.sequences.push(0); changed = true;
      }
      const n = state.ids.length, index = new Map(state.ids.map((id, i) => [id, i]));
      const detached = detachedHistory.get(state), history = work ?? detached;
      rebind = !!detached;
      work = { index, sourceCount: hulls.length, hulls: new Array(n), parent: new Int32Array(n), roots: new Int32Array(n),
        status: new Array(n), layers: new Int32Array(n), segments: new Int32Array(n) };
      for (const h of hulls) {
        const i = index.get(h.id);
        work.layers[i] = h.layer ?? 0;
        work.segments[i] = h.layerSegment ?? 0;
      }
      if (history) {
        work.layers.set(history.layers); work.segments.set(history.segments);
        if (detached) for (let i = 0; i < detached.status.length; i++) work.status[i] = detached.status[i];
        detachedHistory.delete(state);
      }
      scratch.set(state, work);
      changed ||= !detached || detached.sourceCount !== hulls.length;
    }
    work.hulls.fill(null);
    for (const h of hulls) work.hulls[work.index.get(h.id)] = h;
    const n = state.ids.length, tick = Math.floor(at * 2 + 1e-8);
    for (let i = 0; i < n; i++) {
      const h = work.hulls[i], active = h && live(h), layer = h?.layer ?? 0, segment = h?.layerSegment ?? 0;
      if (work.status[i] !== active || work.layers[i] !== layer || work.segments[i] !== segment) {
        // A gateway starts a new edge history, even if both endpoints crossed together.
        if (work.layers[i] !== layer || work.segments[i] !== segment)
          for (let j = 0; j < n; j++) {
            if (state.edges[i]) state.edges[i][j] = 0;
            if (state.edges[j]) state.edges[j][i] = 0;
          }
        changed = true;
      }
      work.status[i] = active; work.layers[i] = layer; work.segments[i] = segment;
    }
    if (!changed && tick === state.tick) {
      if (rebind) for (const group of state.groups) {
        group.picture = make(work.hulls[group.root]);
        for (const i of group.members) bind(work.hulls[i], group.picture, group);
      }
      return state;
    }
    state.tick = tick;
    for (let i = 0; i < n; i++) {
      work.parent[i] = i;
      state.edges[i] ||= [];
      state.edges[i][i] = 0;
    }
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const a = work.hulls[i], b = work.hulls[j];
      let edge = false;
      if (work.status[i] && work.status[j] && side(a) === side(b) && (a.layer ?? 0) === (b.layer ?? 0)) {
        const d2 = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
        edge = state.edges[i][j] ? d2 <= DROP ** 2 : d2 < JOIN ** 2;
      }
      state.edges[i][j] = state.edges[j][i] = +edge;
      if (edge) {
        const x = root(work.parent, i), y = root(work.parent, j);
        work.parent[Math.max(x, y)] = Math.min(x, y);
      }
    }
    for (let i = 0; i < n; i++) work.roots[i] = work.status[i] ? root(work.parent, i) : -1;
    let partitionChanged = state.membership.length !== n;
    for (let i = 0; i < n; i++) if (state.membership[i] !== work.roots[i]) partitionChanged = true;
    if (!partitionChanged && !changed && !rebind) return state;
    const components = new Map(), old = new Map(state.groups.map(g => [g.root, g]));
    for (let i = 0; i < n; i++) if (work.roots[i] >= 0) {
      const r = work.roots[i];
      if (!components.has(r)) components.set(r, []);
      components.get(r).push(i);
    }
    const uses = new Map();
    for (const members of components.values()) {
      const parents = new Set(members.map(i => state.membership[i]).filter(r => old.has(r)));
      for (const r of parents) uses.set(r, (uses.get(r) || 0) + 1);
    }
    const groups = [];
    for (const [r, members] of components) {
      const parents = [...new Set(members.map(i => state.membership[i]).filter(k => old.has(k)))];
      const pictures = parents.map(k => {
        const picture = old.get(k).picture;
        if (picture === undefined) return make(work.hulls[members.find(i => state.membership[i] === k)]);
        return uses.get(k) > 1 ? copyPicture(picture) : picture;
      });
      for (const i of members) if (!old.has(state.membership[i])) pictures.push(make(work.hulls[i]));
      const group = { id: parents.length === 1 && uses.get(parents[0]) === 1 ? old.get(parents[0]).id : state.nextId++,
        root: r, side: side(work.hulls[r]), members,
        picture: pictures.length ? merge(pictures, at) : make(work.hulls[r]) };
      groups.push(group);
    }
    // A hull leaving every bubble (lost or undeployed) keeps a frozen copy, not a live alias of its old picture.
    for (let i = 0; i < n; i++)
      if (work.roots[i] < 0 && old.has(state.membership[i]) && work.hulls[i]) release(work.hulls[i], old.get(state.membership[i]).picture);
    state.membership = Array.from(work.roots); state.groups = groups;
    work.groupByRoot = new Map(groups.map(g => [g.root, g]));
    for (const group of groups) for (const i of group.members) bind(work.hulls[i], group.picture, group);
    return state;
  }
  const idIndexFallback = new WeakMap();
  function idIndex(state) {
    const work = scratch.get(state);
    if (work && work.index.size === state.ids.length) return work.index;
    let index = idIndexFallback.get(state);
    if (!index || index.size !== state.ids.length) {
      index = new Map();
      for (let i = 0; i < state.ids.length; i++) index.set(state.ids[i], i);
      idIndexFallback.set(state, index);
    }
    return index;
  }
  function groupFor(state, id) {
    const index = idIndex(state).get(id);
    if (index === undefined) return undefined;
    const root = state.membership[index];
    const work = scratch.get(state);
    if (work?.groupByRoot) return work.groupByRoot.get(root);
    for (const group of state.groups) if (group.root === root) return group;
  }
  const hullFor = (state, index) => scratch.get(state)?.hulls[index];
  // The high word of an observation ID is the origin's ordinal among its own
  // side's hulls in the shared registration order `table.ids`, never a both-side
  // index: it reveals nothing about opposing hulls. IDs are unique per side, and
  // observations are only ever delivered within the originating side.
  function originWord(table, i, sideOf) {
    const origins = table.origins ||= [];
    if (origins[i]) return origins[i];
    while (origins.length < table.ids.length) origins.push(0);
    const own = sideOf(table.ids[i]);
    if (own == null) throw new Error(`Observation origin ${table.ids[i]} has no side.`);
    let ordinal = 1;
    for (let j = 0; j < i; j++) if (sideOf(table.ids[j]) === own) ordinal++;
    return origins[i] = ordinal;
  }
  function observationId(state, id, sideOf) {
    const i = idIndex(state).get(id);
    return originWord(state, i, sideOf) * 4294967296 + 2 * ++state.sequences[i] + 1;
  }
  function destinations(state, hulls, source, readyAt, c) {
    const own = groupFor(state, source.id), result = [];
    for (const group of state.groups) {
      if (group === own || group.side !== side(source)) continue;
      let nearest, range = Infinity;
      for (const i of group.members) {
        const h = hullFor(state, i) || hulls.find(h => h.id === state.ids[i]);
        if (!h || (h.layer ?? 0) !== (source.layer ?? 0)) continue;
        const d = Math.hypot(h.x - source.x, h.y - source.y);
        if (d < range || d === range && h.id < nearest.id) { nearest = h; range = d; }
      }
      if (nearest) result.push({ receiverId: nearest.id, deliveredAt: readyAt + range / c });
    }
    return result;
  }
  // `writable` returns an editable replacement for an immutable first-seen contact.
  function unionContacts(lists, aliases = {}, writable = q => q) {
    const result = [], ids = new Map(), observations = new Map(), slots = new Map(),
      idKeys = new Map(), obsKeys = new Map();
    const bindId = (key, target) => {
      if (key == null) return;
      ids.set(key, target);
      let list = idKeys.get(target);
      if (!list) idKeys.set(target, list = []);
      if (!list.includes(key)) list.push(key);
    };
    const bindObs = (key, target) => {
      if (key == null) return;
      observations.set(key, target);
      let list = obsKeys.get(target);
      if (!list) obsKeys.set(target, list = []);
      if (!list.includes(key)) list.push(key);
    };
    const swapRecord = (target, next) => {
      if (next === target) return target;
      const slot = slots.get(target);
      slots.delete(target); slots.set(next, slot); result[slot] = next;
      const oldIds = idKeys.get(target);
      if (oldIds) {
        idKeys.delete(target); idKeys.set(next, oldIds);
        for (let i = 0; i < oldIds.length; i++) if (ids.get(oldIds[i]) === target) ids.set(oldIds[i], next);
      }
      const oldObs = obsKeys.get(target);
      if (oldObs) {
        obsKeys.delete(target); obsKeys.set(next, oldObs);
        for (let i = 0; i < oldObs.length; i++) if (observations.get(oldObs[i]) === target) observations.set(oldObs[i], next);
      }
      return next;
    };
    const makeEditable = target => swapRecord(target, writable(target));
    const sameStringList = (a, b) => {
      if ((a !== undefined) !== (b !== undefined)) return false;
      const la = a?.length || 0, lb = b?.length || 0;
      if (la !== lb) return false;
      for (let i = 0; i < la; i++) if (a[i] !== b[i]) return false;
      return true;
    };
    const unionStringList = (a, b, extra, excludeId) => {
      const hasA = a && a.length > 0, hasB = b && b.length > 0;
      if (!hasA && !hasB && extra === undefined) return undefined;
      const out = [...new Set([...(a || []), ...(extra !== undefined ? [extra] : []), ...(b || [])])]
        .filter(id => id !== excludeId).sort();
      return out.length ? out : undefined;
    };
    const applyLineage = (target, nextMerged, nextAliases) => {
      delete target.mergedFrom;
      delete target.aliases;
      if (nextMerged) target.mergedFrom = nextMerged;
      if (nextAliases) target.aliases = nextAliases;
    };
    const cloneAuthoritative = (source, id) => {
      const base = writable(source);
      const next = base === source ? { ...source } : base;
      if (next.id !== id) next.id = id;
      return next;
    };
    const epochOf = c => c.measurementEpoch ?? c._measurement?.epoch ?? c.epoch ?? -Infinity;
    const absorb = (survivor, donor) => {
      const id = survivor.id;
      const donorId = donor.id;
      const donorSlot = slots.get(donor);
      if (donorSlot !== undefined) {
        result[donorSlot] = null;
        slots.delete(donor);
      }
      const donorIds = idKeys.get(donor) || [donorId];
      idKeys.delete(donor);
      const donorObs = obsKeys.get(donor);
      obsKeys.delete(donor);
      const donorObsId = donor.observationId;
      const nextMerged = unionStringList(survivor.mergedFrom, donor.mergedFrom, donorId, id);
      const nextAliases = unionStringList(survivor.aliases, donor.aliases, undefined, id);
      const lastOwnEchoAt = Math.max(survivor.lastOwnEchoAt ?? -Infinity, donor.lastOwnEchoAt ?? -Infinity);
      if (epochOf(donor) > epochOf(survivor)) {
        survivor = swapRecord(survivor, cloneAuthoritative(donor, id));
      } else {
        survivor = makeEditable(survivor);
      }
      if (Number.isFinite(lastOwnEchoAt)) survivor.lastOwnEchoAt = lastOwnEchoAt;
      if (!sameStringList(survivor.mergedFrom, nextMerged) || !sameStringList(survivor.aliases, nextAliases)) {
        applyLineage(survivor, nextMerged, nextAliases);
      }
      for (let i = 0; i < donorIds.length; i++) {
        const k = donorIds[i];
        if (k !== id) aliases[k] = id;
        bindId(k, survivor);
      }
      for (const [from, to] of Object.entries(aliases)) {
        if (to === donorId) aliases[from] = id;
      }
      if (donorObs) {
        for (let i = 0; i < donorObs.length; i++) bindObs(donorObs[i], survivor);
      }
      if (donorObsId != null) bindObs(donorObsId, survivor);
      if (survivor.observationId != null) bindObs(survivor.observationId, survivor);
      return survivor;
    };
    let compacted = false;
    for (const list of lists) for (const q of list) {
      const byId = ids.get(q.id);
      const byObs = q.observationId != null ? observations.get(q.observationId) : undefined;
      let old = byId || byObs;
      if (byId && byObs && byId !== byObs) {
        const keep = slots.get(byId) <= slots.get(byObs) ? byId : byObs;
        const drop = keep === byId ? byObs : byId;
        old = absorb(keep, drop);
        compacted = true;
      }
      if (!old) {
        slots.set(q, result.length);
        result.push(q);
        bindId(q.id, q);
        bindObs(q.observationId, q);
      } else {
        const id = old.id;
        const newer = epochOf(q) > epochOf(old);
        const nextMerged = unionStringList(old.mergedFrom, q.mergedFrom, q.id !== id ? q.id : undefined, id);
        const nextAliases = unionStringList(old.aliases, q.aliases, undefined, id);
        if (newer) {
          const next = cloneAuthoritative(q, id);
          if (!sameStringList(next.mergedFrom, nextMerged) || !sameStringList(next.aliases, nextAliases)) {
            applyLineage(next, nextMerged, nextAliases);
          }
          old = swapRecord(old, next);
        } else {
          const lineageChanged = !sameStringList(old.mergedFrom, nextMerged) || !sameStringList(old.aliases, nextAliases);
          if (q.id !== id || lineageChanged) old = makeEditable(old);
          if (lineageChanged) applyLineage(old, nextMerged, nextAliases);
        }
        if (q.id !== id) {
          aliases[q.id] = id;
          bindId(q.id, old);
        }
        if (q.observationId != null) bindObs(q.observationId, old);
        if (old.observationId != null) bindObs(old.observationId, old);
      }
    }
    const final = compacted ? result.filter(Boolean) : result;
    const liveIds = new Set(final.map(c => c.id));
    normalizeAliases(aliases, liveIds, ids);
    return final;
  }
  function normalizeAliases(aliases, liveIds, resolvedMap = null) {
    if (!aliases || typeof aliases !== "object") return aliases;
    for (const id of liveIds) delete aliases[id];
    for (const [from, rawTo] of Object.entries(aliases)) {
      if (liveIds.has(from)) { delete aliases[from]; continue; }
      if (rawTo == null) continue;
      let cur = rawTo;
      const visited = new Set([from]);
      while (cur != null) {
        if (resolvedMap && resolvedMap.has(cur)) {
          cur = resolvedMap.get(cur).id;
          break;
        }
        if (liveIds.has(cur)) break;
        if (visited.has(cur)) { cur = null; break; }
        visited.add(cur);
        if (!Object.prototype.hasOwnProperty.call(aliases, cur)) break;
        cur = aliases[cur];
      }
      if (cur === from) delete aliases[from];
      else aliases[from] = cur;
    }
    return aliases;
  }
  function friendlyOf(ship, id) {
    return ship?.receivedIntel?.friendly?.[id];
  }
  function settlementStep(state, hulls, at, seconds, maxSpeed) {
    const n = hulls.length;
    if (n < 2) return seconds;
    const index = idIndex(state);
    const threshold = 2 * maxSpeed * seconds;
    const liveIdx = [], liveHulls = [], liveIds = [];
    for (let i = 0; i < n; i++) {
      const h = hulls[i];
      if (!live(h)) continue;
      liveIdx.push(index.get(h.id) ?? -1);
      liveHulls.push(h);
      liveIds.push(side(h));
    }
    const m = liveHulls.length;
    for (let i = 0; i < m; i++) {
      const a = liveHulls[i], ai = liveIdx[i], sa = liveIds[i], la = a.layer ?? 0, row = ai >= 0 ? state.edges[ai] : null;
      for (let j = i + 1; j < m; j++) {
        const b = liveHulls[j];
        if (sa !== liveIds[j] || la !== (b.layer ?? 0)) continue;
        const bi = liveIdx[j];
        const edge = row && bi >= 0 ? row[bi] : 0, distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (Math.abs(distance - (edge ? DROP : JOIN)) <= threshold)
          return Math.min(seconds, (Math.floor(at * 2 + 1e-8) + 1) / 2 - at);
      }
    }
    return seconds;
  }
  return { JOIN, DROP, create, detach, settle, copy, groupFor, hullFor, observationId, originWord, side, destinations, live, unionContacts,
    normalizeAliases, friendlyOf, settlementStep };
});
