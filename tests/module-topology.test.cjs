"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js"), { hash } = require("../system-service.cjs");
function world(modules = { drive: 10, sensor: 8, laser: 8, shield: 4, capture: 2 }, options = {}) {
  const w = S.create(1573, 12, options);
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival);
    p.ships = [p.ships[0]]; p.ships[0].modules = { capture: 1, ...modules }; p.speed = 0;
    S.deploy(w, side, p);
  }
  return w;
}
function totals(w, side = "a") {
  const ships = w.ships.filter(s => s.side === side);
  return { mass: ships.reduce((n, s) => n + S.mass(s), 0),
    px: ships.reduce((n, s) => n + S.mass(s) * s.vx, 0), py: ships.reduce((n, s) => n + S.mass(s) * s.vy, 0),
    charge: ships.reduce((n, s) => n + s.shieldBank, 0),
    hp: ships.reduce((n, s) => n + s.inventory.reduce((q, m) => q + m.hp, 0), 0),
    signature: ships.reduce((n, s) => n + s.signature, 0) };
}
test("canonical and aliased module orders agree across separation, transfer and completed merge", async t => {
  const Fleet = require("../fleet-intelligence.js");
  for (const topology of ["separate", "transfer", "merge"]) await t.test(topology, () => {
    const run = targetId => {
      const w = world({ drive: 2, laser: 2 }, { rulesVersion: 21 }), parent = w.ships[0], childId = "a-child";
      const [keeper, moved] = parent.inventory.filter(m => m.type === "laser");
      const drive = parent.inventory.find(m => m.type === "drive");
      const separate = { kind: "separate", shipId: parent.id, childId, moduleIds: [drive.id, moved.id] };
      let reconfigure, shipIds = [parent.id, childId];
      if (topology === "separate") reconfigure = [separate];
      else {
        S.applyCommands(w, "a", { reconfigure: [separate] }, { assess: false });
        const child = w.ships.find(s => s.id === childId);
        S.dockTargets(w); w.time += 10; require("../local-fleet.js").step(w, 10, S.RULES);
        if (topology === "transfer") reconfigure = [{ kind: "dock", shipId: childId, targetId: parent.id, moduleIds: [moved.id] }];
        else {
          S.applyCommands(w, "a", { reconfigure: [{ kind: "dock", shipId: childId, targetId: parent.id }] }, { assess: false });
          S.dockTargets(w); w.time += 10; S.dockingStep(w, 10);
          assert.equal(child.inventory.length, 0);
          shipIds = [parent.id];
        }
      }
      const target = { id: "track-current", aliases: ["track-old"], kind: "track", ownerId: parent.id, layer: parent.layer,
        x: parent.x + 1000, y: parent.y, vx: 0, vy: 0, epoch: w.time, deliveredAt: w.time, observations: 3 };
      const picture = Fleet.ensure(parent);
      picture.contacts[target.id] = target;
      (picture.contactAliases ||= {})["track-old"] = target.id;
      w.intel.a.contacts.push(target);
      const command = { groups: [{ shipIds, moduleMissions: { [keeper.id]: { mode: "track", targetId }, [moved.id]: { enabled: false } } }],
        ...(reconfigure && { reconfigure }) };
      const report = S.validateCommands(w, "a", command, { assess: false });
      if (targetId === "track-old") assert.ok(report.contactResolutions?.some(row => row.to === target.id));
      const forecast = S.preview(w, "a", command, { horizon: .5 }).paths.map(({ id, surfaceAssessment, points }) =>
        ({ id, surfaceAssessment, points }));
      S.applyCommands(w, "a", command, { assess: false });
      const owner = w.ships.find(s => s.inventory.includes(moved));
      assert.equal(owner.id, topology === "separate" ? childId : parent.id);
      assert.equal(keeper.mission.targetId, target.id);
      assert.equal(moved.mission.enabled, false);
      assert.equal(w.events.filter(e => e.type === "contact-target-resolved").length, targetId === "track-old" ? 1 : 0);
      return [owner.id, keeper.mission, moved.mission, forecast];
    };
    assert.deepEqual(run("track-old"), run("track-current"));
  });
});
test("splitting a temporarily disabled laser never installs the layer as the child's default", () => {
  const w = world({ drive: 2, laser: 1 }), source = w.ships[0], laser = source.inventory.find(m => m.type === "laser");
  const owner = { ownerShipId: source.id, ownerKind: "doctrine", ownerId: "quiet" };
  S.applySystemPatch(w, source, { systems: { laser: { enabled: false } } },
    { missionOperation: { add: { ...owner, expiry: { kind: "doctrine-review" } } } });
  const child = S.Topology.split(w, source, [laser.id], "a-detached");
  assert.equal(child.systems.laser.enabled, true);
  assert.equal(laser.mission.enabled, false);
  S.retireDoctrineMissions(source, w, owner);
  assert.equal(laser.mission.enabled, true);
  S.applySystemPatch(w, child, { resetModuleMissions: ["laser"] });
  assert.equal(laser.mission.enabled, true);
});
test("transfer renames buried synchronization and task bindings without merging actuation groups", () => {
  const w = world({ drive: 2, sensor: 2, shield: 1 }), source = w.ships[0];
  const [a, b] = source.inventory.filter(m => m.type === "sensor"), shield = source.inventory.find(m => m.type === "shield");
  const child = S.Topology.split(w, source, [b.id], "a-detached");
  const task = { id: "paint", name: "Paint", mode: "fixed", heading: 0, width: 1, focusWidth: .5,
    policy: "coverage", active: true, schedule: { period: 2, duty: .5, phase: 0 }, targetId: null };
  S.applySystemPatch(w, child, { systems: { sensor: { groups: [{ ...task, moduleIds: [b.id] }] } } });
  S.applySystemPatch(w, source, { systems: { sensor: { groups: [{ ...task, moduleIds: [a.id] }] } },
    moduleMissions: { [shield.id]: { strategy: "sync-open", syncSystem: "sensor", syncGroupId: "paint" } } });
  const issued = { ownerShipId: source.id, ownerKind: "doctrine", ownerId: "shield" };
  S.applySystemPatch(w, source, {
    systems: { sensor: { groups: [{ ...task, id: "survey", moduleIds: [a.id] }] } },
    moduleMissions: { [shield.id]: { strategy: "steady", syncGroupId: null } },
  },
    { missionOperation: { add: { ...issued, expiry: { kind: "doctrine-review" } } } });
  const actuation = shield.actuationGroup;
  S.Topology.transfer(w, source, child, [a.id, shield.id]);
  assert.deepEqual(child.systems.sensor.groups.find(g => g.id === "survey").moduleIds, [a.id]);
  S.retireDoctrineMissions(source, w, issued);
  assert.equal(shield.actuationGroup, actuation);
  assert.equal(shield.mission.syncGroupId, "paint-joined-1");
  assert.deepEqual(child.systems.sensor.groups.find(g => g.id === shield.mission.syncGroupId).moduleIds, [a.id]);
});
test("a shield-only transfer clears orphaned synchronization instead of binding a receiver's namesake", () => {
  const w = world({ drive: 2, sensor: 2, shield: 1 }), source = w.ships[0];
  const [a, b] = source.inventory.filter(m => m.type === "sensor"), shield = source.inventory.find(m => m.type === "shield");
  const target = S.Topology.split(w, source, [b.id], "a-detached");
  const group = { id: "paint", name: "Paint", mode: "fixed", heading: 0, width: 1, focusWidth: .5,
    policy: "coverage", active: true, schedule: { period: 2, duty: .5, phase: 0 }, targetId: null };
  for (const [ship, module] of [[source, a], [target, b]])
    S.applySystemPatch(w, ship, { systems: { sensor: { groups: [{ ...group, moduleIds: [module.id] }] } } });
  S.applySystemPatch(w, source, { moduleMissions: { [shield.id]: { strategy: "sync-open", syncSystem: "sensor", syncGroupId: "paint" } } });
  const overlay = { ownerShipId: source.id, ownerKind: "response", ownerId: "steady" };
  S.applySystemPatch(w, source, { moduleMissions: { [shield.id]: { strategy: "steady" } } }, {
    missionOperation: { add: { ...overlay, expiry: { kind: "cue", at: 5 } } } });
  S.Topology.transfer(w, source, target, [shield.id]);
  assert.equal(shield.missionLayers.strategy.base.value, "steady");
  S.retireDoctrineMissions(source, w, overlay);
  assert.equal(shield.mission.strategy, "steady");
  assert.equal(shield.mission.syncGroupId, null);
  assert.deepEqual(target.systems.sensor.groups.map(g => g.id), ["paint"]);
  S.applyCommands(w, "a", { groups: [{ shipIds: [target.id], moduleMissions: { [shield.id]: { width: .7 } } }] }, { assess: false });
  assert.equal(shield.mission.width, .7);
});
test("a buried laser cue can be repaired on transfer without dropping a separate enable overlay", () => {
  const w = world({ drive: 2, laser: 1 }), source = w.ships[0], laser = source.inventory.find(m => m.type === "laser");
  const target = S.Topology.split(w, source, [source.inventory[0].id], "a-detached");
  const cue = { ownerKind: "doctrine", ownerShipId: source.id, ownerId: "aim" };
  const enable = { ownerKind: "response", ownerShipId: source.id, ownerId: "enable" };
  S.applySystemPatch(w, source, { moduleMissions: { [laser.id]: { enabled: false } } });
  for (const [owner, mission] of [[cue, { mode: "track", targetId: "donor-only", heading: 1.4 }],
    [enable, { mode: "fixed", targetId: null, enabled: true }]])
    S.applySystemPatch(w, source, { moduleMissions: { [laser.id]: mission } },
      { missionOperation: { add: { ...owner, expiry: { kind: "cue", at: 5 } } } });
  S.Topology.transfer(w, source, target, [laser.id]);
  assert.ok(laser.missionLayers.targetId.layers.every(layer => layer.value === null));
  assert.equal(laser.mission.enabled, true);
  S.retireDoctrineMissions(source, w, cue);
  assert.equal(laser.mission.enabled, true);
  S.retireDoctrineMissions(source, w, enable);
  assert.equal(laser.mission.enabled, false);
  assert.notEqual(laser.mission.heading, 1.4);
});
function synchronizationFixture() {
  const w = world({ drive: 2, sensor: 2, shield: 1 }), ship = w.ships[0];
  const sensors = ship.inventory.filter(m => m.type === "sensor"), shield = ship.inventory.find(m => m.type === "shield");
  const groups = sensors.map((m, i) => ({ id: i ? "search" : "paint", name: `Sensor ${i}`, moduleIds: [m.id],
    mode: "fixed", heading: 0, width: 1, focusWidth: .5, policy: "coverage", targetId: null, active: true,
    schedule: { period: 2, duty: .5, phase: 0 } }));
  S.applySystemPatch(w, ship, { systems: { sensor: { groups } } });
  const temporary = (id, kind, patch) => {
    const owner = { ownerShipId: ship.id, ownerKind: kind, ownerId: id };
    S.applySystemPatch(w, ship, patch, { missionOperation: { add: { ...owner, expiry: { kind: "cue", at: 5 } } } });
    return owner;
  };
  const editWidth = () => S.applyCommands(w, "a",
    { groups: [{ shipIds: [ship.id], moduleMissions: { [shield.id]: { width: .7 } } }] }, { assess: false });
  return { w, ship, sensors, shield, groups, temporary, editWidth };
}
test("detaching the active paint sensor falls back without erasing the buried paint binding", () => {
  const { w, ship, sensors, shield, groups, temporary, editWidth } = synchronizationFixture();
  S.applySystemPatch(w, ship, { moduleMissions: { [shield.id]: { strategy: "sync-open", syncSystem: "sensor", syncGroupId: "paint" } } });
  const swap = temporary("swap", "doctrine", { systems: { sensor: {
    groups: groups.map((group, i) => ({ ...group, moduleIds: [sensors[1 - i].id] }))
  } } });
  S.Topology.split(w, ship, [sensors[1].id], "a-detached");
  assert.equal(shield.mission.strategy, "steady");
  assert.equal(shield.mission.syncGroupId, null);
  editWidth();
  S.retireDoctrineMissions(ship, w, swap);
  assert.equal(shield.mission.strategy, "sync-open");
  assert.equal(shield.mission.syncGroupId, "paint");
  assert.equal(shield.mission.width, .7);
});
test("retiring synchronization beneath a response projects a valid steady shield", () => {
  const { w, ship, shield, temporary, editWidth } = synchronizationFixture();
  S.applySystemPatch(w, ship, { moduleMissions: { [shield.id]: { syncSystem: "sensor" } } });
  const bind = temporary("bind", "doctrine", { moduleMissions: { [shield.id]: { syncGroupId: "paint" } } });
  temporary("open", "response", { moduleMissions: { [shield.id]: { strategy: "sync-open" } } });
  assert.equal(shield.mission.strategy, "sync-open");
  S.retireDoctrineMissions(ship, w, bind);
  assert.equal(shield.mission.strategy, "steady");
  assert.equal(shield.mission.syncGroupId, null);
  editWidth();
  assert.equal(shield.mission.width, .7);
});
test("seeded regrouping, expiry and restore sequences preserve bindings and standing intent", async t => {
  const C = require("../captain-model.js"), Combat = require("../combat-model.js"), Commands = require("../play-commands.js");
  const Fleet = require("../fleet-intelligence.js");
  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const fs = require("node:fs/promises"), path = require("node:path");
  const dir = path.join(__dirname, `.ownership-seeds-${process.pid}-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const template = world({ drive: 3, sensor: 2, laser: 1, shield: 1, capture: 2 },
    { rulesVersion: 21, objectiveVisibility: "public-v1" });
  const bodyId = template.relics[0].bodyId, body = template.bodies.find(b => b.id === bodyId);
  template.time = 1000;
  template.sites[bodyId] = { excavation: 0, lastWorkedAt: template.time };
  const parent = template.ships[0], laser = parent.inventory.find(m => m.type === "laser");
  const shield = parent.inventory.find(m => m.type === "shield");
  const sensors = parent.inventory.filter(m => m.type === "sensor");
  const groups = sensors.map((m, i) => ({ id: i ? "search" : "paint", name: `Task ${i}`, mode: "fixed",
    heading: 0, width: 1, focusWidth: .5, active: true, policy: "coverage", targetId: null,
    schedule: { period: 2, duty: .5, phase: 0 }, moduleIds: [m.id] }));
  S.applySystemPatch(template, parent, { systems: { sensor: { groups } }, moduleMissions: {
    [laser.id]: { enabled: false },
    [shield.id]: { mode: "track", targetId: "star", strategy: "sync-open", syncSystem: "sensor", syncGroupId: "paint" }
  } });
  S.Topology.split(template, parent, [parent.inventory[0].id], "a-wing");
  const select = (current, stacks, choose) => {
    const out = { ...current };
    for (const [field, row] of Object.entries(stacks || {})) {
      const entry = choose(row);
      if (Object.hasOwn(entry, "value")) out[field] = entry.value;
      else delete out[field];
    }
    return out;
  };
  let worked = 0, cancelledRestores = 0, completed = 0;
  for (let seed = 1; seed <= 200; seed++) {
    let w = structuredClone(template);
    const issued = [];
    let rng = (seed * 0x9e3779b9) >>> 0;
    const pick = list => {
      rng ^= rng << 13; rng ^= rng >>> 17; rng ^= rng << 5;
      return list[(rng >>> 0) % list.length];
    };
    const fleet = () => w.ships.filter(s => s.side === "a" && s.inventory.length);
    const owners = () => fleet().flatMap(ship => ship.inventory.map(m => [ship, m]));
    const update = (ship, orders, id, kind = "response") => {
      const owner = { ownerShipId: ship.id, ownerKind: kind, ownerId: id, owner: { kind: "reflex", id, at: w.time },
        expiry: { kind: "cue", at: w.time + 100 } };
      issued.push(owner);
      S.applySystemPatch(w, ship, orders, { missionOperation: { add: owner } });
      return owner;
    };
    const project = (mission, groups) => {
      if (mission.syncSystem !== "sensor" || groups.has(mission.syncGroupId)) return mission;
      return { ...mission, syncGroupId: null,
        ...(mission.strategy?.startsWith("sync-") ? { strategy: "steady" } : {}) };
    };
    const check = () => {
      for (const ship of fleet()) {
        const groupIds = new Set(Combat.taskGroups({ modules: ship.inventory, orders: ship.systems }, "sensor")
          .filter(g => ship.inventory.some(m => m.hp > 0 && g.moduleIds.includes(m.id))).map(g => g.id));
        const possibleIds = new Set(groupIds);
        for (const sensor of ship.inventory.filter(m => m.type === "sensor" && m.hp > 0)) {
          const ids = sensor.taskLayers?.id;
          if (ids) for (const row of [ids.base, ...ids.layers]) possibleIds.add(row.value ?? "sensor-all");
        }
        const liveContacts = new Set(w.intel.a.contacts.filter(c => c.ownerId === ship.id).map(c => c.id));
        const order = ship.flight;
        const receipt = ship.captureLegCompletion;
        const pickup = order.mode === "capture" && receipt?.revision === ship.flightRevision && receipt.at >= order.startedAt &&
          receipt.bodyId === order.bodyId && (!order.moduleId || receipt.moduleId === order.moduleId);
        if (pickup) assert.equal(ship.extraction.status, "cargo-acquired", `${seed}: terminal pickup changed`);
        const eligible = order.mode === "capture" && !pickup ? ship.inventory.find(m => m.type === "capture" && m.hp > 0 &&
          (!order.moduleId || order.moduleId === m.id) && !ship.captureCancellations?.moduleIds.includes(m.id) &&
          !w.relics.some(r => r.kind === "carried" && r.moduleId === m.id)) : undefined;
        assert.deepEqual(ship.inventory.filter(m => m.captureState?.flight).map(m => m.id), eligible ? [eligible.id] : [],
          `${seed}: fresh capture binding`);
        for (const m of ship.inventory) {
          if (m.captureState?.flight) {
            assert.equal(m.captureState.originId, ship.id);
            assert.equal(m.captureState.flight.moduleId, m.id);
            assert.equal(m.captureState.binding, ship.captureBinding);
            assert.equal(ship.flight.mode, "capture");
            const { extraction, boundAt } = m.captureState;
            assert.ok((extraction?.coupling ?? 0) <= w.time - boundAt, `${seed}: inherited module coupling`);
          }
          const task = m.type === "sensor";
          const current = task ? Commands.moduleSettings(ship, m) : m.mission;
          if (!current) continue;
          const stacks = task ? m.taskLayers : m.missionLayers;
          let effective = select(current, stacks, row => row.layers.at(-1) || row.base);
          if (task) {
            const published = ship.systems.sensor.groups?.find(g => g.moduleIds.includes(m.id));
            if (effective.id) {
              assert.ok(published?.id === effective.id || published?.id.startsWith(`${effective.id}:`));
              assert.equal(published.name, effective.name);
            }
            delete effective.id;
            delete effective.name;
            effective.focusWidth = Math.min(effective.width, effective.focusWidth);
          }
          if (m.type === "shield") {
            effective = project(effective, groupIds);
            assert.equal(current.targetId, "star", `${seed}: off-layer standing target`);
            assert.equal(current.mode, "track");
          }
          assert.deepEqual(current, effective, `${seed}: published ${m.type} order`);
          const checkRefs = (settings, ids) => {
            for (const id of [settings.targetId, ...(settings.targetIds || [])].filter(Boolean))
              assert.ok(id === "star" || id.startsWith(`private-${ship.id}-`) || liveContacts.has(id), `${seed}: foreign cue ${id}`);
            if (settings.syncGroupId != null && settings.syncSystem === "sensor")
              assert.ok(ids.has(settings.syncGroupId), `${seed}: ${m.id} still synchronizes with ${settings.syncGroupId}`);
          };
          const base = select(current, stacks, row => row.base);
          checkRefs(base, possibleIds); checkRefs(current, groupIds);
          for (const row of Object.values(stacks || {})) for (const owner of row.layers) {
            const layer = select(base, stacks, r => r.layers.find(entry =>
              entry.ownerShipId === owner.ownerShipId && entry.ownerKind === owner.ownerKind && entry.ownerId === owner.ownerId) || r.base);
            checkRefs(layer, possibleIds);
          }
        }
      }
    };
    for (let step = 0; step < 16; step++) {
      const [ship, module] = pick(owners()), guns = owners().filter(([, m]) => m.type === "laser");
      const shields = owners().filter(([, m]) => m.type === "shield"), id = `event-${step}`;
      switch (pick([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])) {
        case 0:
          if (ship.inventory.length > 1) S.Topology.split(w, ship, [module.id], `a-child-${step}`);
          break;
        case 1:
        case 2: {
          const other = pick(fleet().filter(s => s !== ship));
          if (other) {
            if (step % 2) S.Topology.transfer(w, ship, other, [module.id]);
            else S.Topology.merge(w, ship, other);
          }
          break;
        }
        case 3: {
          const [current, gun] = guns[0];
          const targetId = `private-${current.id}-${step}`;
          w.intel.a.contacts.push({ id: targetId, type: "ship", kind: "track", ownerId: current.id, layer: 0,
            epoch: w.time, deliveredAt: w.time });
          const cue = update(current, { moduleMissions: { [gun.id]: { mode: "track", targetId } } }, id, "doctrine");
          if (step % 2) {
            const overlay = update(current, { moduleMissions: { [gun.id]: { enabled: true, mode: "fixed", targetId: null } } }, `${id}-cue`);
            overlay.expiry.at = w.time;
            w.intel.a.contacts = w.intel.a.contacts.filter(c => c.id !== targetId);
            C.applyReview(w, S, { at: w.time, results: [] });
            S.retireDoctrineMissions(current, w, cue);
          }
          break;
        }
        case 4: {
          const [current, bank] = shields[0];
          update(current, { moduleMissions: { [bank.id]: { strategy: "steady" } } }, id);
          break;
        }
        case 5: {
          const owner = pick(issued);
          if (owner) S.retireDoctrineMissions(w.ships.find(s => s.id === owner.ownerShipId), w, owner);
          break;
        }
        case 6:
        case 7: {
          const [current, slot] = pick(owners().filter(([, m]) => m.type === "capture"));
          const flight = step % 2 ? { mode: "capture", bodyId, ...(seed % 2 ? { moduleId: slot.id } : {}) } : { mode: "coast" };
          Fleet.settleBubbles(w);
          const survey = Fleet.ensureSurvey(current);
          (survey.bodyEvidence ||= {})[bodyId] = { bodyId, status: "surveyed", epoch: w.time };
          S.commitMissionFlight(current, S.planMissionFlight(current, { baseOwner: { kind: "commander", at: w.time } },
            { flight: { ...flight, startedAt: w.time } }), w);
          if (flight.mode === "capture") {
            assert.equal(current.captureTarget.status, "committed");
            delete survey.bodyEvidence[bodyId];
            if (step % 3 === 0) S.applySystemPatch(w, current, { moduleMissions: { [slot.id]: null } });
          }
          break;
        }
        case 8: {
          const current = fleet().find(s => s.inventory.filter(m => m.type === "sensor").length === 2);
          const effective = current?.systems.sensor.groups;
          if (effective?.length === 2) {
            const [a, b] = effective;
            update(current, { systems: { sensor: { groups: [
              { ...a, moduleIds: b.moduleIds }, { ...b, moduleIds: a.moduleIds }
            ] } } }, id, "doctrine");
          }
          break;
        }
        case 9: {
          const [current, bank] = shields[0];
          const overlays = [.4, .6, .9].map((width, i) =>
            update(current, { moduleMissions: { [bank.id]: { width } } }, `${id}-${i}`));
          const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
          for (const i of orders[seed % orders.length]) {
            S.retireDoctrineMissions(current, w, overlays[i]);
            check();
          }
          break;
        }
      }
      for (const current of fleet()) {
        const p = S.bodyPose(w.bodies, bodyId, w.time);
        Object.assign(current, { layer: pick([0, 0, 1]), x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy });
      }
      const before = w.sites[bodyId].excavation;
      S.capture(w, 1);
      if (w.sites[bodyId].excavation > before) {
        assert.ok(fleet().some(s => s.flight.mode === "capture"), `${seed}: coast advanced excavation`);
        worked++;
      }
      check();
      if (step === seed % 16) {
        const cancelled = seed % 2 && fleet().find(s => s.flight.mode === "capture" && s.flight.moduleId && s.captureBinding);
        if (cancelled) S.applySystemPatch(w, cancelled, { moduleMissions: { [cancelled.flight.moduleId]: null } });
        const ref = await writeSave(dir, { world: w, native: null }, seed);
        const { world: restored } = await restoreSave(dir, ref);
        await fs.unlink(path.join(dir, ref.file));
        if (cancelled) {
          const restoredShip = restored.ships.find(s => s.id === cancelled.id);
          assert.deepEqual(restoredShip.captureCancellations, { index: 0, moduleIds: [cancelled.flight.moduleId] });
          assert.equal(restoredShip.inventory.find(m => m.id === cancelled.flight.moduleId).captureState, undefined);
          cancelledRestores++;
        }
        assert.deepEqual(restored, w, `${seed}: save round-trip`);
        w = restored;
        check();
      }
      w.time++;
    }
    const bases = new Map(owners().filter(([, m]) => m.mission).map(([ship, m]) =>
      [m, [ship, select(m.mission, m.missionLayers, row => row.base)]]));
    for (const owner of issued) {
      S.retireDoctrineMissions(w.ships.find(s => s.id === owner.ownerShipId), w, owner);
      check();
    }
    check();
    for (const [m, [ship, base]] of bases) {
      const ids = new Set(Combat.taskGroups({ modules: ship.inventory, orders: ship.systems }, "sensor").map(g => g.id));
      assert.deepEqual(m.mission, project(base, ids), `${seed}: retired overlay changed the standing mission`);
    }
    if (seed % 10 === 0) {
      w = structuredClone(template);
      const current = fleet()[0], wing = fleet()[1], place = at => {
        const p = S.bodyPose(w.bodies, bodyId, at);
        Object.assign(current, { layer: 0, x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy });
      };
      const spareModule = wing.inventory.find(m => m.type === "capture");
      if (spareModule) S.Topology.transfer(w, wing, current, [spareModule.id]);
      w.sites[bodyId].excavation = S.RULES.excavationDwell;
      place(w.time);
      S.commitMissionFlight(current, S.planMissionFlight(current, { baseOwner: { kind: "commander", at: w.time } },
        { flight: { mode: "capture", bodyId, startedAt: w.time } }), w);
      S.capture(w, 0);
      w.time += pick([20, 90, 299]); place(w.time); S.capture(w, 0);
      const first = current.inventory.find(m => m.captureState?.flight);
      const at = w.time + pick([.5, 1, 2]);
      place(at);
      S.Topology.split(w, current, [first.id], `a-extractor-${seed}`, undefined, { at });
      const spare = current.inventory.find(m => m.captureState?.flight);
      assert.equal(spare.captureState.boundAt, at);
      w.time = at + pick([1, 120, 299]); place(w.time); S.capture(w, 0); check();
      w.time = at + S.RULES.captureDwell; place(w.time); S.capture(w, 0); check();
      assert.equal(current.extraction.status, "cargo-acquired");
      w.time++; place(w.time); S.capture(w, 0); check();
      completed++;
    }
  }
  assert.ok(worked > 0, "exercise both working and untasked capture states");
  assert.ok(cancelledRestores > 0 && completed > 0, "exercise saved cancellations and terminal handoffs");
});
test("transfer clears receiver-local cues even when the receiver has the same local contact suffix", () => {
  const Commands = require("../play-commands.js");
  const w = world({ drive: 2, sensor: 2, laser: 2 }), source = w.ships[0];
  const sensors = source.inventory.filter(m => m.type === "sensor"), guns = source.inventory.filter(m => m.type === "laser");
  const receiver = S.Topology.split(w, source, [sensors[1].id, source.inventory[0].id], "a-receiver");
  const donorCue = `contact-${source.id}-31`, ownCue = "contact-a-receiver-31";
  source.systems.sensor.groups = [{ ...source.systems.sensor, id: "donor", name: "Donor cue",
    moduleIds: [sensors[0].id], mode: "track", targetId: donorCue, heading: -2.864,
    schedule: { period: 2, duty: 1, phase: 0 } }];
  receiver.systems.sensor.groups[0].targetId = ownCue;
  receiver.systems.sensor.groups[0].mode = "track";
  guns[0].mission = { ...source.systems.laser, mode: "track", targetId: donorCue };
  guns[0].nextFire = 43;
  const notices = [];
  S.Topology.transfer(w, source, receiver, [sensors[0].id, guns[0].id], { onCueClear: row => notices.push(row) });
  const sensor = Commands.moduleSettings(receiver, sensors[0]);
  assert.equal(sensor.targetId, null); assert.equal(sensor.mode, "off"); assert.equal(sensor.active, false);
  assert.equal(Commands.moduleSettings(receiver, sensors[1]).targetId, ownCue);
  assert.equal(guns[0].mission.targetId, null); assert.equal(guns[0].mission.enabled, false);
  assert.equal(guns[0].nextFire, 43);
  assert.equal(receiver.inventory.find(m => m.id === sensors[0].id), sensors[0]);
  assert.ok(notices.every(n => n.shipId === receiver.id && !JSON.stringify(n).includes(donorCue)));
  assert.equal(receiver.systemOwners.sensor.groups.source, "topology", "old whole-group restoration no longer owns the assignments");
  assert.equal(source.systemOwners.sensor.groups.source, "topology");
  assert.doesNotThrow(() => S.validateCommands(w, "a", { groups: [{ shipIds: [receiver.id] }] }));
});
test("separation reports cleared donor cues but preserves public body tasks and physical clocks", () => {
  const Commands = require("../play-commands.js"), w = world({ drive: 2, sensor: 2, laser: 1 }), source = w.ships[0];
  const sensors = source.inventory.filter(m => m.type === "sensor");
  const settings = { ...source.systems.sensor, mode: "track", schedule: { period: 2, duty: 1, phase: 0 } };
  source.systems.sensor.groups = [
    { ...settings, id: "private", name: "Private cue", moduleIds: [sensors[0].id], targetId: "contact-donor-31" },
    { ...settings, id: "public", name: "Public body", moduleIds: [sensors[1].id], targetId: w.bodies[0].id }];
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: source.id,
    childId: "a-cued-child", moduleIds: sensors.map(m => m.id) }] });
  const child = w.ships.find(s => s.id === "a-cued-child");
  assert.equal(Commands.moduleSettings(child, sensors[0]).mode, "off");
  assert.equal(Commands.moduleSettings(child, sensors[1]).targetId, w.bodies[0].id);
  const notice = S.observe(w, "a").events.find(e => e.type === "module-cue-cleared");
  assert.equal(notice.shipId, child.id); assert.equal(notice.reason, "receiver-changed");
  assert.match(notice.recovery, /own delivered contact IDs/);
  assert.ok(!S.observe(w, "b").events.some(e => e.type === "module-cue-cleared"));
});
test("whole-system fields retask existing sensor groups in validation, runtime and captain ownership", () => {
  const Commands = require("../play-commands.js"), w = world({ drive: 2, sensor: 2 }), ship = w.ships[0];
  const sensors = ship.inventory.filter(m => m.type === "sensor");
  ship.systems.sensor.groups = sensors.map((m, i) => ({ ...ship.systems.sensor, id: `group-${i}`, name: `Sensor ${i}`,
    moduleIds: [m.id], mode: "track", targetId: `old-${i}`, heading: i, width: .5,
    policy: "coverage", focusWidth: .5, schedule: { period: 2, duty: .5, phase: 0 } }));
  const patch = { systems: { sensor: { mode: "fixed", targetId: null, heading: -2.202, width: 2.4 } } };
  const expected = sensors.map(m => Commands.moduleSettings(ship, m, patch));
  assert.ok(expected.every(s => s.mode === "fixed" && s.targetId === null && s.heading === -2.202 && s.width === 2.4));
  const response = { orders: patch };
  assert.ok(Commands.responseWrites(ship, response).every(w => w.fields.heading === -2.202));
  S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], ...patch }] });
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], ...patch }] });
  assert.deepEqual(sensors.map(m => Commands.moduleSettings(ship, m)), expected);
  assert.deepEqual(ship.systems.sensor.groups.map(g => g.id), ["group-0", "group-1"]);
  assert.ok(ship.systems.sensor.groups.every(g => g.schedule.duty === .5));
  assert.ok(sensors.every(m => Commands.moduleOwner(ship, m, "heading").kind === "commander"));
});
test("an individual sensor mission changes only its aperture and can return to hull settings", () => {
  const Commands = require("../play-commands.js"), w = world({ drive: 2, sensor: 2 }), ship = w.ships[0];
  const [first, second] = ship.inventory.filter(m => m.type === "sensor");
  const original = Commands.moduleSettings(ship, second);
  const order = mission => ({ groups: [{ shipIds: [ship.id], moduleMissions: { [first.id]: mission } }] });
  const command = order({ heading: 1.5, width: .3, mode: "fixed", active: false });
  const draft = Commands.moduleSettings(ship, first, command.groups[0]);
  S.applyCommands(w, "a", command, { assess: false });
  const retained = Commands.moduleSettings(ship, second);
  for (const field of ["heading", "width", "mode", "active"]) {
    assert.equal(Commands.moduleSettings(ship, first)[field], draft[field]);
    assert.equal(retained[field], original[field]);
    assert.equal(ship.systems.sensor[field], original[field]);
  }
  assert.throws(() => S.validateCommands(w, "a", order({ mode: "track", targetId: "undelivered" }), { assess: false }),
    error => error.issues?.some(issue => issue.path.endsWith(`moduleMissions.${first.id}.targetId`)));
  S.applyCommands(w, "a", order(null), { assess: false });
  assert.equal(Commands.moduleSettings(ship, first).heading, original.heading);
  assert.equal(Commands.moduleSettings(ship, first).width, original.width);
});
test("transferred v18 deception drops invalid receiver cues and retired spectral band lists", () => {
  const Commands = require("../play-commands.js"), w = world({ drive: 2, sensor: 1, deceiver: 1 }, { rulesVersion: 21 });
  const source = w.ships[0], module = source.inventory.find(m => m.type === "deceiver");
  const receiver = S.Topology.split(w, source, [source.inventory[0].id], "a-receiver");
  source.systems.deceiver = { ...source.systems.deceiver, mode: "track", effect: "conceal", targetId: "donor-private",
    signalTargetId: "self", concealBands: ["drive", "deceiver"], projectBands: ["sensor"] };
  delete source.systems.deceiver.groups;
  S.Topology.transfer(w, source, receiver, [module.id]);
  const task = Commands.moduleSettings(receiver, module);
  assert.equal(task.targetId, null); assert.equal(task.effect, "none");
  assert.equal(task.concealBands, null); assert.equal(task.projectBands, null);
  assert.doesNotThrow(() => S.validateCommands(w, "a", { groups: [{ shipIds: [receiver.id] }] }));
});
test("separation clears a receiver-bound navigation address to the child's legal coast default", () => {
  const w = world({ drive: 2 }), source = w.ships[0];
  source.systems.navigation = { ...source.systems.navigation, mode: "guided", targetId: "donor-private" };
  assert.doesNotThrow(() => S.validateCommands(w, "a", { groups: [{ shipIds: [source.id] }] }));
  const child = S.Topology.split(w, source, [source.inventory[0].id], "a-navigation-child");
  assert.equal(child.systems.navigation.targetId, null);
  assert.equal(child.systems.navigation.mode, "coast");
  assert.doesNotThrow(() => S.validateCommands(w, "a", { groups: [{ shipIds: [child.id] }] }));
});
test("topology primitives use explicit local epochs without resetting hardware or unrelated revisions", () => {
  const w = world({ drive: 2, laser: 2, shield: 2 }), [parent, other] = w.ships;
  const moving = parent.inventory.filter(module => ["laser", "shield"].includes(module.type)).slice(0, 2);
  const original = new Map(parent.inventory.map(module => [module.id, module]));
  const child = S.Topology.split(w, parent, moving.map(module => module.id), "a-clock-child", "Clock child", { at: 7 });
  assert.equal(w.time, 0); assert.equal(child.flight.startedAt, 7);
  S.Topology.merge(w, child, parent, { at: 11 });
  assert.equal(child.flight.startedAt, 11);
  for (const module of parent.inventory) assert.equal(module, original.get(module.id));
  const before = hash(w);
  assert.throws(() => S.Topology.transfer(w, parent, other, [parent.inventory[0].id], { at: Infinity }), /finite/);
  assert.equal(hash(w), before);
});
test("group sizes and initial group count are bounded only by purchased physical inventory", () => {
  const w = world(); assert.ok(w.ships[0].inventory.length > 16);
  const v = S.create(12, 14), p = S.initialPlan("a", v.entryBearings.a, v.arrival);
  p.ships = Array.from({ length: 30 }, (_, i) => ({ ...S.clone(p.ships[0]), id: `a-${i}`, modules: { drive: 1 }, offset: -30000 + i * 2000 }));
  assert.equal(S.validateDeployment(v, "a", p).spent, 30);
});
test("repeated split/merge conserves damaged inventory, spent banks, signature, mass and linear momentum", () => {
  const w = world(), parent = w.ships[0];
  parent.inventory[0].hp = 3; parent.shieldBank = 17;
  parent.vx = 21; parent.vy = -7; parent.shieldLastHit = -2; parent.laserNextFire = 43;
  for (const m of parent.inventory) {
    if (m.type === "laser") m.nextFire = 43;
    if (m.type === "shield") m.lastHit = -2;
  }
  const before = totals(w), ids = parent.inventory.map(m => m.id), hardware = new Map(parent.inventory.map(m => [m.id, m.hp]));
  for (let i = 0; i < 20; i++) {
    const modules = parent.inventory.filter(m => ["drive", "laser", "sensor"].includes(m.type)).slice(0, 4).map(m => m.id);
    S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds: modules }] });
    const child = w.ships.findLast(s => s.inventory.length && s.id !== parent.id && s.side === "a");
    assert.equal(child.vx, parent.vx); assert.equal(child.vy, parent.vy);
    for (const [key, value] of Object.entries(before)) assert.ok(Math.abs(totals(w)[key] - value) < 1e-9, key);
    S.Topology.merge(w, child, parent);
    for (const [key, value] of Object.entries(before)) assert.ok(Math.abs(totals(w)[key] - value) < 1e-9, key);
  }
  assert.deepEqual(parent.inventory.map(m => m.id).sort(), ids.sort());
  for (const m of parent.inventory) assert.equal(m.hp, hardware.get(m.id));
  assert.equal(parent.laserNextFire, 43);
  assert.equal(w.dockingDissipation, 0);
});
test("invalid partitions are atomic and IDs are owned and never reused", () => {
  const w = world(), parent = w.ships[0], id = parent.inventory[0].id;
  for (const ids of [[], [id, id], ["missing"], [w.ships[1].inventory[0].id], parent.inventory.map(m => m.id)]) {
    const before = hash(w);
    assert.throws(() => S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds: ids }] }),
      e => e.issues[0].path.startsWith("reconfigure[0]"));
    assert.equal(hash(w), before);
  }
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds: [id], childId: "a-child" }] });
  S.Topology.merge(w, w.ships.find(s => s.id === "a-child"), parent);
  assert.throws(() => S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds: [id], childId: "a-child" }] }),
    e => e.issues[0].code === "CHILD_ID");
});
test("different module cooldown epochs survive joining and a new late tactical epoch without being overwritten by receiver defaults", async () => {
  const w = world({ drive: 2, laser: 2, shield: 2 }), parent = w.ships[0];
  w.time = 100;
  const guns = parent.inventory.filter(m => m.type === "laser"), shields = parent.inventory.filter(m => m.type === "shield");
  guns[0].nextFire = 140; guns[1].nextFire = 160;
  shields[0].lastHit = 90; shields[1].lastHit = 95;
  parent.laserNextFire = 160; parent.shieldLastHit = 95;
  const child = S.Topology.split(w, parent, [guns[0].id, shields[0].id], "a-clock-child");
  S.Topology.merge(w, child, parent);
  assert.deepEqual(guns.map(m => m.nextFire), [140, 160]);
  assert.deepEqual(shields.map(m => m.lastHit), [90, 95]);
  parent.systems.laser.enabled = false; parent.systems.shield.enabled = false;
  await B.enter(w, S, [[parent.id, w.ships[1].id]]); await B.advance(w, S, 1);
  assert.deepEqual(parent.inventory.filter(m => m.type === "laser").map(m => m.nextFire).sort(), [140, 160]);
  assert.deepEqual(parent.inventory.filter(m => m.type === "shield").map(m => m.lastHit).sort(), [90, 95]);
});
test("autonomous friendly rendezvous meets physical dwell; merge dissipates relative kinetic energy without banking it", async () => {
  const w = world({ drive: 4, sensor: 2 }), parent = w.ships[0], ids = parent.inventory.slice(0, 2).map(m => m.id);
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds: ids, childId: "a-dock" }] });
  const child = w.ships.find(s => s.id === "a-dock");
  child.x += 20; child.vy = .5;
  S.applyCommands(w, "a", { reconfigure: [{ kind: "dock", shipId: child.id, targetId: parent.id }] });
  for (let i = 0; i < 12 && child.inventory.length; i++) await S.advance(w, 60);
  assert.equal(child.inventory.length, 0);
  assert.ok(w.events.some(e => e.type === "groups-merged"));
  assert.equal(parent.inventory.length, 7);
  assert.ok(w.dockingDissipation >= 0);
  assert.equal(parent.shieldBank, 0);
  assert.equal(parent.laserBank, undefined);
});
test("10 second dwell cannot be bypassed by near position, high relative speed or another layer", async () => {
  const w = world({ drive: 2, sensor: 2 }), parent = w.ships[0];
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds: [parent.inventory[0].id], childId: "a-dock" }] });
  const child = w.ships.find(s => s.id === "a-dock");
  child.layer = 1;
  assert.throws(() => S.applyCommands(w, "a", { reconfigure: [{ kind: "dock", shipId: child.id, targetId: parent.id }] }),
    e => e.issues[0].code === "DOCK_LAYER");
  child.layer = parent.layer;
  S.applyCommands(w, "a", { reconfigure: [{ kind: "dock", shipId: child.id, targetId: parent.id }] });
  S.dockTargets(w); w.time += 5; S.dockingStep(w, 5);
  assert.ok(child.inventory.length); assert.equal(child.docking.dwell, 5);
  S.dockTargets(w); w.time += 5; S.dockingStep(w, 5);
  assert.equal(child.inventory.length, 0);
});
test("module-only static pickets are legal; loaded module cargo follows the detached child", () => {
  const w = world({ drive: 2, sensor: 1, capture: 2 }), parent = w.ships[0], slots = parent.inventory.filter(m => m.type === "capture");
  for (let i = 0; i < 2; i++) Object.assign(w.relics[i], { kind: "carried", carrierId: parent.id, moduleId: slots[i].id, bodyId: null });
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds: [slots[0].id], childId: "a-loaded" },
    { kind: "separate", shipId: parent.id, moduleIds: [parent.inventory.find(m => m.type === "sensor").id], childId: "a-picket" }] });
  assert.equal(S.observe(w, "a").own.find(s => s.id === "a-loaded").cargoCount, 1);
  assert.equal(S.observe(w, "a").own.find(s => s.id === "a-picket").acceleration, 0);
  assert.equal(S.carriedRelics(w, parent).length, 1);
});
test("a tactical split preserves module state and in-flight photons through a paused native save", async () => {
  const w = world({ drive: 2, sensor: 1, laser: 1 }), parent = w.ships[0];
  await B.enter(w, S, [[parent.id, w.ships[1].id]]);
  await S.advance(w, 60);
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id,
    moduleIds: [parent.inventory.find(m => m.type === "drive").id], childId: "a-flight" }] });
  const restored = await restoreBoundary(w); await S.advance(w, 60);
  await S.advance(restored, 60);
  assert.deepEqual(restored, w);
  assert.equal(w.time, 120);
  assert.equal(S.observe(w, "a").own.find(s => s.id === "a-flight").inventory.length, 1);
});
test("actual emitted pulses survive target/source separation at a paused native save", async () => {
  let w = world({ drive: 2, sensor: 2, laser: 2 });
  for (const ship of w.ships) {
    ship.x = ship.side === "a" ? 0 : 500; ship.y = 0; ship.vx = ship.side === "a" ? 1 : -1;
    ship.systems.shield.enabled = false; ship.systems.sensor.active = true;
  }
  S.remember(w);
  await B.enter(w, S, [[w.ships[0].id, w.ships[1].id]]);
  // Slow light is an explicit test fixture so a real pulse spans a decision boundary.
  w.engagement.config.c = 1000; w = S.clone(w);
  for (let i = 0; i < 30 && !w.tacticalFrame.beams.length; i++) await B.advance(w, S, .5);
  assert.ok(w.tacticalFrame.beams.length, "actual fire from delivered moving tracks leaves a pulse in flight");
  const pulses = S.clone(w.tacticalFrame.beams), parent = w.ships[0];
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id,
    moduleIds: [parent.inventory.find(m => m.type === "drive").id], childId: "a-pulse-child" }] });
  const restored = await restoreBoundary(w);
  await B.advance(w, S, 1); await B.advance(restored, S, 1);
  assert.deepEqual(restored, w);
  assert.ok(w.events.some(e => e.type === "combat-fire"));
  assert.ok(pulses.every(p => Number.isFinite(p.energy) && p.actorId !== "a-pulse-child"));
});
test("two loaded modules physically dock, score together, then the cargo-free receiver translates", async () => {
  const w = world({ drive: 2, capture: 2 }), parent = w.ships[0];
  const slots = parent.inventory.filter(m => m.type === "capture");
  for (let i = 0; i < 2; i++) Object.assign(w.relics[i], { kind: "carried", bodyId: null, moduleId: slots[i].id });
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id,
    moduleIds: [slots[0].id], childId: "a-loaded-dock" }] });
  S.applyCommands(w, "a", { reconfigure: [{ kind: "dock", shipId: "a-loaded-dock", targetId: parent.id }] });
  for (let i = 0; i < 12 && w.ships.find(s => s.id === "a-loaded-dock").inventory.length; i++) await S.advance(w, 60);
  assert.equal(S.carriedRelics(w, parent).length, 2);
  assert.equal(w.ships.find(s => s.id === "a-loaded-dock").inventory.length, 0);
  parent.layer = 0; parent.x = S.RULES.outerRadius - 1; parent.y = 0; parent.vx = 2;
  await S.advance(w, 60);
  assert.equal(w.objectives.score.a, 2); assert.equal(w.winner, "a");
  assert.equal(S.carriedRelics(w, parent).length, 0);
  const eligibility = S.clone(w); eligibility.phase = "planning"; eligibility.winner = null;
  assert.doesNotThrow(() => S.validateCommands(eligibility, "a", {
    groups: [{ shipIds: [parent.id], flight: { mode: "crash-translate", toLayer: 1 } }] }));
});
test("a detached paid drive/warhead is an actual accelerated missile, not a teleport or free payload", async () => {
  const w = world({ drive: 2, warhead: 1 }), parent = w.ships[0], target = w.ships[1];
  for (const ship of w.ships) { ship.x = ship.side === "a" ? 0 : 100; ship.y = 0; ship.systems.laser.enabled = false; }
  const ids = [parent.inventory.find(m => m.type === "drive").id, parent.inventory.find(m => m.type === "warhead").id];
  const contact = { id: "target", ownerId: parent.id, kind: "track", layer: parent.layer,
    x: target.x, y: target.y, vx: 0, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: .1, velocitySigma: 0 };
  w.intel.a.contacts = [contact];
  require("../fleet-intelligence.js").receive(w, parent, { id: "target-fix", kind: "contact", receiverLocal: true,
    originId: parent.id, observedAt: 0, sentAt: 0, data: contact }, { at: 0 });
  const before = totals(w);
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds: ids, childId: "a-missile" }],
    groups: [{ shipIds: ["a-missile"], flight: { mode: "strike", contactId: "target", horizon: 60 } }] });
  const missile = w.ships.find(s => s.id === "a-missile");
  assert.equal(missile.x, parent.x); assert.equal(missile.vx, parent.vx);
  assert.equal(totals(w).mass, before.mass); assert.ok(S.acceleration(missile) > 0);
  await B.enter(w, S, [[missile.id, target.id]]);
  for (let i = 0; i < 12 && missile.alive; i++) await B.advance(w, S, 5);
  assert.ok(missile.x > 0 && missile.vx > 0);
  assert.equal(missile.alive, false);
  assert.ok(w.events.some(e => e.type === "combat-blast"));
  const replay = await restoreBoundary(w); replay.phase = "planning";
  const checkpoint = await B.checkpoint(replay, S);
  assert.equal(checkpoint.time, w.time);
});
