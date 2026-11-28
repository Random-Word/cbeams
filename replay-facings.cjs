"use strict";
const rounded = n => Number.isFinite(n) ? Math.round(n * 10000) / 10000 : null;
const angle = n => rounded(Math.atan2(Math.sin(n), Math.cos(n)));
const operational = (ship, module) => ship.alive !== false && module.hp > 0 && module.alive !== false;
function scheduledAt(schedule, time) {
  if (!schedule) return true;
  const phase = ((time - schedule.phase) % schedule.period + schedule.period) % schedule.period;
  return schedule.duty >= 1 || schedule.duty > 0 && phase < schedule.period * schedule.duty - 1e-9;
}
function facing(ship, module, type, heading, width, on, mode, extra = {}) {
  return { id: module.id, type, heading: angle(heading), width: rounded(width),
    state: !operational(ship, module) ? "destroyed" : !on ? "off" :
      type === "shield" && module.shieldCharge <= 0 ? "depleted" : "on", mode, ...extra };
}

// Metadata lives outside the pinned frame and its clones: never in a CORE
// checkpoint, SYSTEM canonical state, native record or physics input.
function createCapture() {
  const metadata = new WeakMap();
  return {
    record(frame, states) {
      metadata.set(frame, new Map(states.map(state => [state.id, state.facings])));
    },
    clone(value, copy) {
      if (value && typeof value === "object") {
        if (metadata.has(value)) metadata.set(copy, metadata.get(value));
        if (Array.isArray(value.frames)) value.frames.forEach((frame, i) => {
          if (metadata.has(frame)) metadata.set(copy.frames[i], metadata.get(frame));
        });
      }
      return copy;
    },
    get(frame, id) { return metadata.get(frame)?.get(id); },
  };
}
function instrumentCombat(source) {
  const legacyClone = "const clone = value => JSON.parse(JSON.stringify(value));";
  const modernClone = "function clone(value) {";
  const helperClone = "    clone,\n";
  const markers = ["if (settlement !== false || !runtime.settlementFrames) frames.push(frame);",
    "emissionEvents: clone(emissionEvents.filter(e => e.time <= t)) });",
    "emissionEvents: emissionEvents.filter(e => e.time <= t) }));", "frames.push(frame);"];
  const marker = markers.find(value => source.includes(value));
  const hasLegacy = source.includes(legacyClone), hasModern = !hasLegacy && source.includes(modernClone);
  const hasHelper = !hasLegacy && !hasModern && source.includes(helperClone) && source.includes("CombatHelpersMod");
  const hasPointing = source.includes("function pointing(");
  const hasShield = source.includes("function shieldRaisedAt(") || /\bshieldRaisedAt\b/.test(source);
  if (!marker || !(hasLegacy || hasModern || hasHelper) || !hasPointing || !hasShield) return source;
  const withClone = hasLegacy
    ? source.replace(legacyClone, "const clone = value => global.__cbeamsReplayFacingCapture.clone(value, JSON.parse(JSON.stringify(value)));")
    : hasModern
      ? source.replace(modernClone, "function clone(value) { return global.__cbeamsReplayFacingCapture.clone(value, __cbeamsOrigClone(value)); }\n  function __cbeamsOrigClone(value) {")
      : source
          .replace(helperClone, "    clone: __cbeamsOrigClone,\n")
          .replace("    replayClone,\n", "    replayClone: __cbeamsOrigReplayClone,\n")
          .replace("  } = CombatHelpersMod;", "  } = CombatHelpersMod;\n  const clone = value => global.__cbeamsReplayFacingCapture.clone(value, __cbeamsOrigClone(value));\n  const replayClone = value => global.__cbeamsReplayFacingCapture.clone(value, __cbeamsOrigReplayClone(value));");
  const withRunners = hasHelper
    ? withClone.replace("createRunners({", "createRunners({ clone, replayClone,")
    : withClone;
  return withRunners
    .replace(marker, marker + `
      global.__cbeamsReplayFacingCapture.record(${marker.startsWith("if (settlement") ? "frame" : "frames.at(-1)"}, bodies.map(b => ({
        id: b.id, facings: global.__cbeamsReplayCombatFacings(b, windows, t, c,
          (part, previous) => pointing(b, observers.get(b.id), part, previous),
          m => shieldRaisedAt({ ...b, moduleActuator: true, orders: { ...b.orders,
            laser: m.syncedLaserMission || b.orders?.laser, shield: m.mission || b.orders?.shield } }, t),
          deceptionTasks(b, t), ${source.includes("function pointingWidth(") ? "part => pointingWidth(b, observers.get(b.id), part)" : "part => part.width"})
      })));
`);
}
function combatFacings(body, windows, time, config, pointing, raised, deception, width = part => part.width) {
  const ship = { ...body, inventory: body.modules }, result = [];
  for (const module of body.modules.filter(m => !m.payloadId)) {
    if (module.type === "sensor") {
      for (const window of windows.filter(w => w.ownerId === body.id && w.moduleIds.includes(module.id))) {
        const group = body.orders?.sensor?.groups?.find(g => g.moduleIds.includes(module.id)) || body.orders?.sensor;
        result.push(facing(ship, module, "sensor", window.heading, window.width,
          window.active && (window.kind !== "targeter" || config.sensorPower !== 0),
          group?.mode || "auto", { channel: window.kind === "scout" ? "passive" : "active" }));
      }
    } else if (module.type === "shield") {
      const mission = module.mission || body.orders?.shield;
      const cooling = time < (module.lastHit ?? body.shield?.lastHit ?? -1e9) + config.shieldCooldown;
      const on = mission ? raised(module) : body.shield?.up ?? body.shieldEnabled !== false;
      result.push(facing(ship, module, "shield",
        config.moduleGroups && mission ? pointing(mission, mission.heading) : body.shield?.heading ?? body.shieldHeading,
        config.moduleGroups && mission ? width(mission) : body.shield?.width ?? config.shieldWidth,
        on, mission?.mode || config.shieldHeadingMode,
        operational(ship, module) && on && cooling ? { state: "cooling" } : {}));
    } else if (module.type === "laser") {
      const mission = module.mission || body.orders?.laser;
      if (mission) result.push(facing(ship, module, "laser",
        config.moduleGroups ? pointing(mission, mission.heading) : body.laserHeading, width(mission),
        mission.enabled && scheduledAt(mission.schedule, time) && config.laserPower !== 0, mission.mode));
    } else if (module.type === "deceiver") {
      const group = body.orders?.deceiver?.groups?.find(g => g.moduleIds.includes(module.id)) || body.orders?.deceiver;
      const resolved = deception.find(g => g.id === group?.id) || (!body.orders?.deceiver?.groups ? deception[0] : null);
      if (resolved) result.push(facing(ship, module, "deceiver", resolved.heading, resolved.width,
        resolved.count > 0 && resolved.effect !== "none", group?.mode || "fixed", { effect: resolved.effect }));
    }
  }
  return result;
}
function installCombat(filename) {
  const Module = require("node:module"), path = require("node:path"), fs = require("node:fs");
  const capture = global.__cbeamsReplayFacingCapture || createCapture(), source = fs.readFileSync(filename, "utf8");
  const instrumented = instrumentCombat(source);
  if (instrumented !== source) {
    global.__cbeamsReplayFacingCapture = capture;
    global.__cbeamsReplayCombatFacings = combatFacings;
    const loaded = new Module(filename, module);
    loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
    require.cache[filename] = loaded; loaded._compile(instrumented, filename); loaded.loaded = true;
  }
  return capture;
}
function installSystemReader(filename) {
  const Module = require("node:module"), path = require("node:path"), fs = require("node:fs");
  const source = fs.readFileSync(filename, "utf8");
  if (source.includes("createSystemCore({")) {
    const loaded = new Module(filename, module);
    loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
    require.cache[filename] = loaded;
    loaded._compile(source.replace("createSystemCore({", "createSystemCore({ exposeReplayRead: true, "), filename);
    loaded.loaded = true;
    return loaded.exports;
  }
  if (!source.includes("function groups(")) return require(filename);
  const loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  require.cache[filename] = loaded;
  loaded._compile(source + "\nmodule.exports.__replayRead = { groups, Combat };\n", filename);
  loaded.loaded = true;
  return loaded.exports;
}
function sampleFacings(game, world, ship, frame, capture) {
  const captured = capture?.get(frame, ship.id);
  if (captured) return captured;
  const result = [], read = game.__replayRead;
  const rawBody = frame?.bodies?.find(b => b.id === ship.id);
  const windows = frame?.windows || frame?.sensorCones;
  // Only an exact current frame may supply dynamic combat state.
  if (rawBody && windows) {
    const body = { ...rawBody, modules: rawBody.modules || ship.inventory };
    // Older uninstrumentable readers can still show their actual published
    // sensor windows and aggregate shield, not invented per-module track aims.
    for (const m of body.modules) if (m.type === "sensor")
      for (const w of windows.filter(w => w.ownerId === ship.id && w.moduleIds?.includes(m.id)))
        result.push(facing(ship, m, "sensor", w.heading ?? w.dir, w.width ?? w.halfAngleRad * 2,
          w.active, body.orders?.sensor?.mode || "auto", { channel: w.kind === "scout" ? "passive" : "active" }));
    for (const m of body.modules) if (m.type === "shield" && !m.mission && body.shield)
      result.push(facing(ship, m, "shield", body.shield.heading, body.shield.width, body.shield.up,
        body.orders?.shield?.mode || "fixed"));
    return result;
  }
  const orders = ship.systems || {};
  const contacts = world.intel?.[ship.side]?.contacts || [];
  for (const type of ["sensor", "deceiver"]) {
    const groups = read?.groups?.(ship, type, world.time, contacts, world.bodies, world.ships, true);
    for (const m of ship.inventory.filter(m => m.type === type)) {
      const raw = orders[type]?.groups?.find(g => g.moduleIds.includes(m.id)) || orders[type];
      const resolved = groups?.find(g => g.moduleIds?.includes(m.id));
      const part = resolved || raw;
      if (!part) continue;
      const aim = !resolved && game.systemPointing?.(ship, part, world.time, contacts, world.bodies, world.ships) || part;
      const on = part.mode !== "off" && scheduledAt(part.schedule, world.time);
      if (type === "sensor") {
        // ACTIVE adds ranging to the listening aperture; it does not replace it.
        // Strategic groups use their explicit schedule, combat uses actual windows.
        result.push(facing(ship, m, type, aim.heading, aim.width, on, part.mode, { channel: "passive" }));
        if (part.active) result.push(facing(ship, m, type, aim.heading, aim.width, on, part.mode, { channel: "active" }));
      } else result.push(facing(ship, m, type, aim.heading, aim.width,
        on && part.effect !== "none", part.mode, { effect: part.effect }));
    }
  }
  for (const m of ship.inventory.filter(m => ["shield", "laser"].includes(m.type))) {
    const part = m.mission || orders[m.type];
    if (!part) continue;
    let heading = part.heading, width = part.width;
    if (game.systemPointing) {
      const aim = game.systemPointing(ship, part, world.time, contacts, world.bodies, world.ships);
      heading = aim.heading; width = aim.width;
    } else if (!["fixed", "off"].includes(part.mode)) {
      const local = contacts.filter(c => c.ownerId === ship.id && (c.layer ?? 0) === (ship.layer ?? 0));
      const target = part.targetId ? local.find(c => c.id === part.targetId) ||
        ((ship.layer ?? 0) === 0 ? game.publicBodyTarget?.(world.bodies, part.targetId, world.time) : null) ||
        world.ships.find(s => s.id === part.targetId && s.side === ship.side && s.alive &&
          (s.layer ?? 0) === (ship.layer ?? 0)) : part.mode === "auto" ? local.find(c => c.kind === "track") : null;
      if (target) {
        const age = Math.max(0, world.time - (target.epoch ?? world.time));
        heading = target.kind === "bearing" ? target.bearing :
          Math.atan2(target.y + (target.vy || 0) * age - ship.y, target.x + (target.vx || 0) * age - ship.x);
      }
    }
    const on = m.type === "shield" && read?.Combat?.shieldRaisedAt ?
      read.Combat.shieldRaisedAt({ ...ship, moduleActuator: true, modules: ship.inventory,
        orders: { ...orders, shield: part, laser: m.syncedLaserMission || orders.laser } }, world.time) :
      part.enabled && scheduledAt(part.schedule, world.time);
    result.push(facing(ship, m, m.type, heading, width, on, part.mode));
  }
  return result;
}
function projectFacings(frame, game, world, physicalFrame, capture) {
  const facings = new Map(world.ships.map(ship => [ship.id, compact(sampleFacings(game, world, ship, physicalFrame, capture))]));
  return Object.fromEntries(["a", "b", "truth"].map(side => [side, { ...frame[side],
    ships: frame[side].ships.map(({ facings: ignored, ...ship }) => ({ ...ship,
      ...(side === "truth" || ship.side === side ? { facings: facings.get(ship.id) || [] } : {}) })) }]));
}
function compact(facings) {
  const groups = new Map();
  for (const { id, ...facing } of facings) {
    const key = JSON.stringify(facing), existing = groups.get(key);
    if (existing) existing.ids.push(id);
    else groups.set(key, { ...facing, ids: [id] });
  }
  return [...groups.values()];
}
module.exports = { createCapture, instrumentCombat, combatFacings, installCombat, installSystemReader, sampleFacings, projectFacings };
