"use strict";
const P = require("./module-physics.js"), Combat = require("./combat-model.js");
const MissionLedger = require("./mission-ledger.cjs");
const { stripConsent } = require("./surface-avoidance.js");
const { isDeepStrictEqual } = require("node:util");
const { cloneJSON: clone } = require("./json-snapshot.js");
function saveResources(ship) {
  P.allocate(ship.inventory);
  const total = ship.shieldBank || 0;
  if (Math.abs(P.bank(ship.inventory, "shield", "shieldCharge") - total) > 1e-9 ||
    ship.inventory.some(m => m.type === "shield" && m.shieldCharge === undefined))
    P.distributeBank(ship.inventory, "shield", total, "shieldCharge");
  for (const m of ship.inventory) {
    if (["laser", "shield"].includes(m.type)) {
      m.mission ??= clone(ship.systems[m.type]);
      m.actuationGroup ??= ship.id;
      if (m.type === "shield" && m.mission.syncSystem === "laser")
        m.syncedLaserMission ??= clone(ship.systems.laser);
    }
    if (m.type === "laser") m.nextFire ??= ship.laserNextFire || 0;
    if (m.type === "shield") m.lastHit ??= ship.shieldLastHit ?? -1e9;
  }
}
function geometry(ship) {
  ship.hullMass = P.structureMass(ship.inventory);
  ship.signature = P.signature(ship.inventory);
  ship.radius = P.radius(ship.inventory);
  P.layoutModules(ship.inventory, ship.radius);
}
function derive(ship) {
  geometry(ship);
  ship.shieldBank = P.bank(ship.inventory, "shield", "shieldCharge");
  ship.laserNextFire = Math.max(0, ...ship.inventory.filter(m => m.type === "laser").map(m => m.nextFire || 0));
  ship.shieldLastHit = Math.max(-1e9, ...ship.inventory.filter(m => m.type === "shield").map(m => m.lastHit ?? -1e9));
  ship.alive = ship.inventory.some(m => m.hp > 0);
  for (const key of ["gatewayGuidance", "interceptPlan", "translationFailure"]) delete ship[key];
}
function copyTask(group, moduleIds) {
  return { ...group, moduleIds,
    ...(group.schedule && { schedule: { ...group.schedule } }),
    ...(group.concealBands && { concealBands: group.concealBands.slice() }),
    ...(group.projectBands && { projectBands: group.projectBands.slice() }) };
}
function tasks(ship) {
  return Object.fromEntries(["sensor", "deceiver"].map(type => [type,
    Combat.taskGroups({ modules: ship.inventory, orders: ship.systems }, type).map(g => ({
      ...copyTask(g, g.moduleIds),
      ...(!g.schedule && { schedule: { period: 2, duty: type === "sensor" ? .85 : 1, phase: 0 } }),
      ...(type === "sensor" ? { policy: g.policy || "coverage", focusWidth: Math.min(g.width, g.focusWidth || .7) } : {}) }))]));
}
function standingSystems(ship) {
  const systems = clone(ship.systems), systemOwners = clone(ship.systemOwners || {});
  for (const [type, rows] of Object.entries(ship.missionLayers || {}))
    for (const [field, { base }] of Object.entries(rows)) {
      if (Object.hasOwn(base, "value")) systems[type][field] = clone(base.value);
      else delete systems[type][field];
      const owners = systemOwners[type] ||= {};
      if (base.owner) owners[field] = clone(base.owner);
      else delete owners[field];
    }
  MissionLedger.constrainSensor(systems.sensor);
  return { systems, systemOwners };
}
function rowsOf(row) {
  return row ? [row.base, ...row.layers] : [];
}
function groupBindings(groups, modules, type) {
  const ids = new Set(groups[type].map(g => g.id));
  for (const m of modules) {
    if (m.type !== type) continue;
    for (const entry of rowsOf(m.taskLayers?.id)) ids.add(entry.value ?? `${type}-all`);
  }
  return ids;
}
function remapBindings(settings, moving, existing, targetModules) {
  const maps = {};
  for (const type of ["sensor", "deceiver"]) {
    const incoming = groupBindings(settings, moving, type), reserved = groupBindings(existing, targetModules, type);
    const renamed = maps[type] = new Map();
    for (const original of incoming) {
      let id = original, n = 1;
      if (reserved.has(id)) do { id = `${original}-joined-${n++}`; } while (incoming.has(id) || reserved.has(id));
      renamed.set(original, id);
      reserved.add(id);
    }
    for (const group of settings[type]) group.id = renamed.get(group.id);
  }
  for (const m of moving) if (m.type !== "shield") {
    for (const entry of rowsOf(m.taskLayers?.id))
      if (maps[m.type]?.has(entry.value)) entry.value = maps[m.type].get(entry.value);
  }
  return maps;
}
function setTasks(ship, settings, at) {
  const owned = new Set(ship.inventory.map(m => m.id));
  for (const type of ["sensor", "deceiver"]) {
    const groups = settings[type].map(g => ({ ...g, moduleIds: g.moduleIds.filter(id => owned.has(id)) })).filter(g => g.moduleIds.length);
    if (groups.length) ship.systems[type].groups = groups; else delete ship.systems[type].groups;
    ((ship.systemOwners ||= {})[type] ||= {}).groups = { kind: "commander", source: "topology", at };
  }
}
function repairMovedMissions(w, ship, modules, settings, maps, at, onCueClear) {
  const publicTarget = id => id === "self" || w.bodies?.some(body => body.id === id || `body:${body.id}` === id) ||
    id === ship.id || w.ships.some(own => own.side === ship.side && own.id === id);
  const group = (type, id) => maps[type]?.get(id) ?? null;
  const baseOwner = { kind: "commander", source: "topology", at };
  const repair = (mission, type, ids, stacks, owners, prefix) => {
    const row = MissionLedger.plan(mission, stacks, null, {}, owners,
      type === "sensor" ? MissionLedger.constrainSensor : undefined, { type, target: publicTarget, group, moved: true, baseOwner });
    if (ids.length && row.repaired.some(field => ["targetId", "targetIds", "signalTargetId"].includes(field)))
      onCueClear?.({ side: ship.side, shipId: ship.id, moduleIds: ids,
        system: prefix ? "shield" : type, fields: prefix ? row.repaired.map(field => `${prefix}.${field}`) : row.repaired });
    return row;
  };
  const store = (module, key, row) => {
    if (row.stacks) module[key] = row.stacks;
    else delete module[key];
    if (key !== "syncedLaserLayers") for (const field of row.repaired)
      if (row.owners[field]) (module.missionOwners ||= {})[field] = row.owners[field];
    return row.next;
  };
  for (const type of ["sensor", "deceiver"]) {
    const projected = [];
    for (const task of settings[type]) {
      for (const module of modules.filter(m => task.moduleIds.includes(m.id))) {
        const layers = module.taskLayers;
        if (layers?.id && !Object.hasOwn(layers.id.base, "value")) {
          layers.id.base = { ...layers.id.base, value: maps[type].get(`${type}-all`) ?? `${type}-all` };
          if (layers.name && !Object.hasOwn(layers.name.base, "value"))
            layers.name.base = { ...layers.name.base, value: `All ${type}s` };
          if (type === "sensor") {
            if (layers.policy) layers.policy.base = { ...layers.policy.base, value: layers.policy.base.value ?? "coverage" };
            if (layers.focusWidth) layers.focusWidth.base = { ...layers.focusWidth.base, value: layers.focusWidth.base.value ?? .7 };
          }
        }
        const { moduleIds, ...settings } = task;
        const next = store(module, "taskLayers", repair(settings, type, [module.id], layers, module.missionOwners));
        let entry = projected.find(entry => isDeepStrictEqual(entry.settings, next));
        if (!entry) projected.push(entry = { settings: next, ids: [] });
        entry.ids.push(module.id);
      }
    }
    settings[type] = projected.map(({ settings, ids }) => ({ ...settings, moduleIds: ids }));
  }
  for (const m of modules) {
    if (m.mission) m.mission = store(m, "missionLayers", repair(m.mission, m.type, [m.id], m.missionLayers, m.missionOwners));
    if (m.syncedLaserMission) m.syncedLaserMission = store(m, "syncedLaserLayers",
      repair(m.syncedLaserMission, "laser", [m.id], m.syncedLaserLayers, undefined, "syncedLaserMission"));
  }
  return repair;
}
function epoch(w, at) {
  if (!Number.isFinite(at) || at < w.time) throw new TypeError("Topology requires a finite accepted or local epoch.");
}
function revokeImpactConsent(ship) {
  ship.flight = stripConsent(ship.flight);
  const order = ship.flightLayers?.order;
  if (!order) return;
  const strip = row => {
    const flight = stripConsent(row.value?.flight);
    return flight && flight !== row.value.flight ? { ...row, value: { ...row.value, flight } } : row;
  };
  const base = strip(order.base), layers = order.layers.map(strip);
  if (base !== order.base || layers.some((row, i) => row !== order.layers[i])) ship.flightLayers = { order: { base, layers } };
}
let defaultHooks = null;
function bindDefaultHooks(hooks) {
  if (!hooks || typeof hooks !== "object") throw new TypeError("bindDefaultHooks requires a hooks object.");
  defaultHooks = hooks;
  return hooks;
}
function resolveHooks(hooks, allowUnboundHooks) {
  const effective = hooks ?? defaultHooks;
  if (!effective && !allowUnboundHooks) {
    throw Object.assign(
      new Error("Topology mutation requires bound system hooks; require system-model.js or pass explicit hooks."),
      { code: "TOPOLOGY_HOOKS_UNBOUND" },
    );
  }
  return effective;
}
function split(w, ship, ids, childId, name, { at = w.time, onCueClear, hooks, allowUnboundHooks = false } = {}) {
  const activeHooks = resolveHooks(hooks, allowUnboundHooks);
  epoch(w, at);
  saveResources(ship);
  const settings = tasks(ship), selected = new Set(ids);
  const { side, x, y, vx, vy, heading, layer, layerSegment, alive } = ship;
  const child = { side, x, y, vx, vy, heading, layer, ...(layerSegment === undefined ? {} : { layerSegment }),
    alive, id: childId, name: name || `${ship.name} / detached`,
    inventory: ship.inventory.filter(m => selected.has(m.id)), flight: { mode: "coast", startedAt: at },
    ...standingSystems(ship), captureReceipts: (ship.captureReceipts || []).filter(r => selected.has(r.moduleId)) };
  delete child.systems.surfaceAvoidance;
  revokeImpactConsent(ship);
  ship.inventory = ship.inventory.filter(m => !selected.has(m.id));
  ship.captureReceipts = (ship.captureReceipts || []).filter(r => !selected.has(r.moduleId) || r.originId === ship.id);
  const childSettings = Object.fromEntries(Object.entries(settings).map(([type, groups]) => [type,
    groups.map(g => copyTask(g, g.moduleIds.filter(id => selected.has(id)))).filter(g => g.moduleIds.length)]));
  const bindings = remapBindings(childSettings, child.inventory, { sensor: [], deceiver: [] }, []);
  const repair = repairMovedMissions(w, child, child.inventory, childSettings, bindings, at, onCueClear);
  for (const [type, mission] of Object.entries(child.systems)) {
    const row = repair(mission, type, [], undefined, child.systemOwners?.[type]);
    child.systems[type] = row.next;
    if (row.repaired.length) Object.assign((child.systemOwners[type] ||= {}), row.owners);
  }
  setTasks(ship, settings, at); setTasks(child, childSettings, at);
  derive(ship); derive(child);
  w.ships.push(child);
  MissionLedger.reindex(w, ship);
  MissionLedger.reindex(w, child);
  if (activeHooks) {
    activeHooks.repairMissionReferences?.(w, ship);
    activeHooks.repairMissionReferences?.(w, child);
    activeHooks.reconcileFlightCapture?.(w, ship, undefined, true, undefined, at);
    activeHooks.reconcileFlightCapture?.(w, child, undefined, true, undefined, at);
  }
  w.usedShipIds ||= w.ships.map(s => s.id);
  if (!w.usedShipIds.includes(childId)) w.usedShipIds.push(childId);
  w.topologyRevision = (w.topologyRevision || 0) + 1;
  return child;
}
function transfer(w, source, target, ids, { at = w.time, onCueClear, hooks, allowUnboundHooks = false } = {}) {
  const activeHooks = resolveHooks(hooks, allowUnboundHooks);
  epoch(w, at);
  revokeImpactConsent(source);
  revokeImpactConsent(target);
  saveResources(source); saveResources(target);
  const selected = new Set(ids), moving = source.inventory.filter(m => selected.has(m.id));
  const a = P.mass(moving), b = P.mass(target.inventory), sum = a + b;
  const dissipated = sum > 0 ? .5 * a * b / sum * ((source.vx - target.vx) ** 2 + (source.vy - target.vy) ** 2) : 0;
  const settings = tasks(target), incoming = tasks(source);
  const movingSettings = Object.fromEntries(Object.entries(incoming).map(([type, groups]) => [type,
    groups.map(g => copyTask(g, g.moduleIds.filter(id => selected.has(id)))).filter(g => g.moduleIds.length)]));
  const bindings = remapBindings(movingSettings, moving, settings, target.inventory);
  repairMovedMissions(w, target, moving, movingSettings, bindings, at, onCueClear);
  for (const type of ["sensor", "deceiver"]) settings[type].push(...movingSettings[type]);
  if (a > 0 && sum > 0) for (const key of ["x", "y", "vx", "vy"])
    target[key] = (source[key] * a + target[key] * b) / sum;
  target.inventory.push(...moving);
  const receipts = target.captureReceipts ||= [];
  for (const receipt of source.captureReceipts || [])
    if (selected.has(receipt.moduleId) && !receipts.includes(receipt)) receipts.push(receipt);
  setTasks(target, settings, at); derive(target);
  source.inventory = source.inventory.filter(m => !selected.has(m.id));
  source.captureReceipts = (source.captureReceipts || []).filter(r => !selected.has(r.moduleId) || r.originId === source.id);
  setTasks(source, incoming, at); derive(source);
  MissionLedger.reindex(w, source);
  MissionLedger.reindex(w, target);
  if (activeHooks) {
    activeHooks.repairMissionReferences?.(w, source);
    activeHooks.repairMissionReferences?.(w, target);
    activeHooks.reconcileFlightCapture?.(w, source, undefined, true, undefined, at);
    activeHooks.reconcileFlightCapture?.(w, target, undefined, true, undefined, at);
  }
  if (!source.inventory.length) {
    activeHooks?.retireDoctrineMissions?.(source, w);
    source.flight = { mode: "coast", startedAt: at };
    delete source.docking;
  }
  w.topologyRevision = (w.topologyRevision || 0) + 1;
  w.dockingDissipation = (w.dockingDissipation || 0) + dissipated;
  return { dissipated, targetId: target.id };
}
function merge(w, source, target, options) {
  const result = transfer(w, source, target, source.inventory.map(m => m.id), options);
  source.mergedInto = target.id;
  return result;
}
module.exports = { saveResources, geometry, derive, split, merge, transfer, bindDefaultHooks };
