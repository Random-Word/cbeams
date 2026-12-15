"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../system-model.js");
const C = require("../combat-model.js");
const B = require("../system-battle.js");
const L = require("../spectral-law.js");
const Commands = require("../play-commands-core.js");
const Play = require("../play-state.js");

const tau = 2 * Math.PI, focus = .7, origin = 4e6;
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
const near = (a, b, delta = .025) => Math.abs(wrap(a - b)) < delta;
const band = (row, kind) => row.spectrum?.snr[L.bandOf(kind)];
const seen = (row, kind) => (row.spectrum?.present & (1 << L.bandOf(kind))) !== 0;
const bearingTo = (from, to) => Math.atan2(to.y - from.y, to.x - from.x);

function scene(helperDeceivers = 1) {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  const fits = {
    a: [{ sensor: 1 }, { sensor: 1 }, { sensor: 1 }],
    b: [{ sensor: 1, shield: 1, drive: 1 }, { deceiver: helperDeceivers }, { deceiver: 1 }],
  };
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0;
    plan.ships = fits[side].map((modules, i) => ({ ...plan.ships[0], id: `${side}-ew-${i}`,
      name: `${side}-${i}`, offset: 75 * i, modules }));
    S.deploy(w, side, plan);
  }
  const [probe, flank, outside, target, helper, peer] = w.ships;
  for (const [i, [x, y]] of [[0, 0], [300, 450], [650, 0], [300, 0], [250, 70], [250, -70]].entries()) {
    const ship = w.ships[i];
    Object.assign(ship, { layer: 0, x: origin + x, y, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
    Object.assign(ship.systems.sensor, { mode: "fixed", heading: 0, width: tau, active: false });
  }
  Object.assign(target.systems.shield, { enabled: true });
  w.relics = [];
  w.history = {}; w.moduleHistory = {}; w.pendingReports = [];
  return { w, probe, flank, outside, target, helper, peer };
}
const task = (ship, fields) => { Object.assign(ship.systems.deceiver, { mode: "fixed", enabled: true, heading: Math.PI, width: focus, ...fields }); };
const issue = (w, ship, fields, module = false) => {
  const moduleId = ship.inventory.find(m => m.type === "deceiver").id;
  const patch = module ? { moduleMissions: { [moduleId]: fields } } : { systems: { deceiver: fields } };
  return { groups: [{ shipIds: [ship.id], ...patch }] };
};
function strategic(w, dwells = 1) {
  const rows = [];
  for (let time = 0; time <= 1 + dwells; time++) {
    w.time = time; S.remember(w);
    if (time < 2) continue;
    w.pendingReports = [];
    S.sense(w);
    for (const r of w.pendingReports) if (r.type === "contact")
      rows.push({ ...r.data, receiverId: r.data.ownerId, deliveredAt: r.availableAt });
  }
  return rows;
}
function tactical(w) {
  const cfg = B.makeConfig(w, S, { seedModuleHistories: false });
  return C.runScenario({ ...cfg, duration: 2 }).observations;
}
const local = (rows, ship, angle, channel) =>
  rows.filter(r => r.receiverId === ship.id && near(r.bearing, angle) && (!channel || r.channel === channel));

test("ally automatic concealment pools live cones in SYSTEM and native sensing without masking echo", () => {
  for (const sense of [strategic, tactical]) for (const preset of ["cloak-vessel", "hide-identity"]) {
    const sample = (cloak, active) => {
      const { w, probe, target, helper, peer } = scene();
      Object.assign(probe.systems.sensor, { active });
      Object.assign(target.systems.sensor, { active: true, width: .2, heading: Math.PI });
      if (cloak) {
        task(helper, { effect: "conceal", allocation: preset, signalTargetId: target.id });
        task(peer, { effect: "conceal", allocation: preset, signalTargetId: target.id });
      }
      const reports = sense(w);
      if (cloak && sense === strategic) {
        const [a, b] = [helper, peer].map(s => w.moduleHistory[s.inventory[0].id].at(-1).effects[0]);
        assert.equal(a.autoLoads, b.autoLoads, "same target and cone share one immutable vector");
        assert.ok(a.autoLoads[L.BAND.shield] > 0, "shares follow the ally's hardware, not the deceivers'");
        if (preset === "cloak-vessel") assert.ok(a.autoLoads[L.BAND.sensor] > a.autoLoads[L.BAND.shield],
          "the ally's active window outweighs steady shield emissions");
      }
      return local(reports, probe, 0, active ? "targeter" : "scout");
    };
    const clear = sample(false, false), cloaked = sample(true, false);
    assert.ok(clear.length && cloaked.length);
    assert.ok(Math.max(...cloaked.map(r => band(r, "shield"))) < Math.max(...clear.map(r => band(r, "shield"))) / 2);
    assert.ok(sample(true, true).some(r => r.kind === "track"), `${sense.name}: coded echo survives ${preset}`);
  }
  const { w, target, helper, peer } = scene();
  const conceal = { effect: "conceal", allocation: "cloak-vessel", signalTargetId: target.id };
  assert.doesNotThrow(() => S.validateCommands(w, "b", issue(w, helper, conceal), { assess: false }));
  target.layer = 1;
  assert.throws(() => S.validateCommands(w, "b", issue(w, helper, conceal), { assess: false }), /same-layer ally/);
  target.layer = 0;
  task(helper, conceal);
  const loads = () => w.moduleHistory[helper.inventory[0].id].at(-1).effects[0].autoLoads;
  S.remember(w);
  const clear = loads();
  task(peer, { effect: "conceal", concealBands: ["shield"], signalTargetId: target.id });
  w.time = 1; S.remember(w);
  assert.ok(loads()[L.BAND.shield] < clear[L.BAND.shield], "cross-hull manual loading frees budget for other bands");
});

test("a focused signed displacer biases one probe and spoils its three-probe cross-fix", () => {
  const sample = (width, bearingOffset, sense = strategic, allDwells = false) => {
    const { w, probe, flank, outside, target, helper } = scene();
    task(helper, { effect: "displace", signalTargetId: target.id, heading: bearingTo(helper, probe), width, bearingOffset });
    const reports = sense(w, allDwells ? 4 : 1);
    return [probe, flank, outside].flatMap(rx => {
      const truth = bearingTo(rx, target), covered = near(bearingTo(helper, rx), bearingTo(helper, probe), width / 2);
      const expected = truth + (covered ? L.displacementAt(1, width, tau, bearingOffset) : 0);
      const selected = local(reports, rx, expected, "scout");
      assert.ok(selected.length, `${sense.name}: ${rx.id} return near ${expected}`);
      return (allDwells ? selected : selected.slice(0, 1)).map(report =>
        ({ ...report, sourceId: rx.id, receiverX: rx.x, receiverY: rx.y, target }));
    });
  };
  for (const sense of [strategic, tactical]) {
    const wide = sample(tau, undefined, sense)[0].bearing;
    const narrow = sample(focus, undefined, sense)[0].bearing;
    const negative = sample(focus, -.12, sense)[0].bearing;
    assert.ok(narrow > wide * 2 && near(negative, -.12), `${sense.name}: shifts ${wide}, ${narrow}, ${negative}`);
  }
  const fit = rows => C.fitPassiveBearings(rows.map((r, i) => ({ ...r, observationId: i + 1 })),
    6, { ...C.DEFAULTS, signalPropagation: "instant-v1" });
  const clear = sample(focus, 0, strategic, true), jammed = sample(focus, -.2, strategic, true);
  const good = fit(clear), poisoned = fit(jammed), { target } = clear[0];
  assert.ok(good && Math.hypot(good.x - target.x, good.y - target.y) < 15);
  assert.ok(!poisoned || Math.hypot(poisoned.x - target.x, poisoned.y - target.y) > 30);
});

test("a phantom is cone-gated, carries ordinary passive bands and never provides an echo or relic activity", () => {
  for (const sense of [strategic, tactical]) for (const active of [false, true]) {
    const { w, probe, outside, helper, target, peer } = scene();
    w.ships = [probe, outside, helper]; delete w.history[target.id]; delete w.history[peer.id];
    const bearing = bearingTo(probe, helper), apparent = wrap(bearing - .18);
    task(helper, { effect: "project", signalTargetId: "self", heading: bearingTo(helper, probe),
      bearingOffset: -.18, projectBands: ["drive", "laser", "capture", "warhead"] });
    Object.assign(probe.systems.sensor, { active, heading: apparent, width: active ? .06 : tau });
    const reports = sense(w);
    const phantom = local(reports, probe, apparent).find(r => seen(r, "drive") && seen(r, "laser"));
    assert.ok(phantom, `${sense.name}: phantom at ${apparent}`);
    assert.equal(phantom.kind, "bearing");
    assert.ok(!Number.isFinite(phantom.x));
    assert.ok(local(reports, probe, apparent).every(r => r.kind === "bearing"));
    assert.equal(Object.keys(phantom).some(k => /phantom|fake|project/i.test(k)), false);
    if (!active) assert.ok(local(reports, probe, bearing).some(r => seen(r, "deceiver")));
    assert.equal(local(reports, outside, wrap(bearingTo(outside, helper) - .18)).length, 0);
    assert.ok(!reports.some(r => r.activity), "cold bands cannot qualify as an operation");
    assert.ok(!w.pendingReports.some(r => ["beacon", "operation"].includes(r.type)));
  }
});

test("phantom defaults arrive after the true source-to-probe light delay", () => {
  const { w, probe, helper } = scene();
  w.ships = [probe, helper];
  const apparent = bearingTo(probe, helper) + .15;
  const delay = Math.hypot(helper.x - probe.x, helper.y - probe.y) / S.SENSOR.c;
  S.remember(w);
  w.time = 1;
  task(helper, { effect: "project", signalTargetId: "self", heading: bearingTo(helper, probe) });
  S.remember(w);
  w.time = 2; S.remember(w);
  const senseAt = time => {
    w.time = time; w.pendingReports = []; S.sense(w);
    return w.pendingReports.filter(r => r.type === "contact" && r.data.ownerId === probe.id && near(r.data.bearing, apparent))
      .map(r => r.data);
  };
  assert.deepEqual(senseAt(1 + .5 * delay), []);
  assert.ok(senseAt(1 + 1.5 * delay).some(row => seen(row, "drive") && seen(row, "laser")));
});

test("project and offset validate across hull and exact-module orders and persist through native restore", async () => {
  const { w, probe, helper, peer } = scene();
  const mission = { effect: "project", mode: "fixed", heading: bearingTo(helper, probe), width: .55,
    signalTargetId: helper.id, bearingOffset: -.26, projectBands: ["shield"] };
  for (const module of [false, true]) {
    for (const fields of [{ effect: "fabricate" }, { bearingOffset: 0 }, { bearingOffset: Infinity }, { bearingOffset: -.51 },
      { bearingOffset: -.009 }, { mode: "jam" }, { mode: "track" }, { allocation: "manual" }, { concealBands: ["drive"] }, { projectBands: [] },
      { projectBands: ["laser", "laser"] }, { projectBands: ["quantum-endpoint"] }, { signalTargetId: peer.id }]) {
      assert.throws(() => S.validateCommands(w, "b", issue(w, helper, { ...mission, ...fields }, module), { assess: false }),
        `${module ? "module" : "hull"} rejects ${JSON.stringify(fields)}`);
    }
    assert.doesNotThrow(() => S.validateCommands(w, "b", issue(w, helper, mission, module), { assess: false }));
  }
  S.applyCommands(w, "b", issue(w, helper, mission, true), { assess: false });
  const cfg = B.makeConfig(w, S, { seedModuleHistories: false });
  let run = C.createInteractiveRun(cfg);
  const moduleId = helper.inventory[0].id;
  const arriving = runner => runner.readSensingSources().get(moduleId).retardedSample({ ...probe, layer: 0 }, .99, S.SENSOR.c);
  try {
    await run.start(); await run.advance({}, 1);
    const before = arriving(run).deceptionGroups;
    assert.deepEqual(before.map(g => [g.effect, g.bearingOffset, g.projectBands]), [["project", -.26, ["shield"]]]);
    const saved = await run.checkpointAsync();
    run.close(); run = C.createInteractiveRun(cfg, { restoreCheckpoint: saved });
    await run.start();
    assert.deepEqual(arriving(run).deceptionGroups, before);
  } finally { run.close(); }
});

test("exact self-emitting orders do not inherit an ally's protected signal", () => {
  const { w, helper, peer } = scene(4);
  const [jam, project, idle, inherited] = helper.inventory.filter(m => m.type === "deceiver");
  const assignments = { [jam.id]: { effect: "jam" },
    [project.id]: { effect: "project", bearingOffset: .2, projectBands: ["drive"] }, [idle.id]: { effect: "none" } };
  const draft = { phase: "orders", command: { groups: [{ shipIds: [helper.id],
    moduleMissions: { [jam.id]: { effect: "conceal", signalTargetId: peer.id } } }] } };
  const edited = Commands.compose(draft, { shipId: helper.id, patch: { moduleMissions: assignments } });
  assert.equal(edited.command.groups[0].moduleMissions[jam.id].signalTargetId, "self");
  for (const hull of [{ effect: "conceal", allocation: "cloak-vessel" }, { effect: "displace", bearingOffset: -.1 }]) {
    S.applyCommands(w, "b", issue(w, helper, { ...hull, signalTargetId: peer.id }), { assess: false });
    for (const fields of [{ effect: "jam" }, { effect: "jam", mode: "jam" }, assignments[project.id]])
      assert.throws(() => S.validateCommands(w, "b", issue(w, helper, { ...fields, signalTargetId: peer.id }, true),
        { assess: false }), error => error.issues?.some(i => i.code === "SPECTRAL_TASK" && i.field === "signalTargetId"));

    const command = { groups: [{ shipIds: [helper.id], moduleMissions: assignments }] };
    assert.equal(Commands.moduleSettings(helper, jam, command.groups[0]).signalTargetId, "self");
    S.validateCommands(w, "b", command, { assess: false });
    S.applyCommands(w, "b", command, { assess: false });
    const tasks = C.taskGroups(B.makeConfig(w, S, { seedModuleHistories: false }).bodies.find(b => b.id === helper.id), "deceiver");
    for (const m of [jam, project, idle])
      assert.equal(tasks.find(g => g.moduleIds.includes(m.id)).signalTargetId, "self");
    const view = Play.commander(S.observe(w, "b"));
    const rows = Play.inspect(view, { kind: "ship", id: helper.id }).data.effectiveDeceivers;
    assert.deepEqual(rows.map(({ moduleId, effect, signalTargetId, source }) => [moduleId, effect, signalTargetId, source]), [
      [jam.id, "jam", "self", "module"], [project.id, "project", "self", "module"],
      [idle.id, "none", "self", "module"], [inherited.id, hull.effect, peer.id, "hull"],
    ]);
    assert.deepEqual(Play.inspect(view, { kind: "modules", id: project.id }).data.module.effectiveDeceiver, {
      moduleId: project.id, effect: "project", signalTargetId: "self", allocation: null,
      concealBands: null, projectBands: ["drive"], bearingOffset: .2,
      mode: helper.systems.deceiver.mode, targetId: null, width: helper.systems.deceiver.width,
      enabled: true, source: "module",
    });
  }
});

test("hull and module deception validate the same own signal targets after staging topology", () => {
  const { w, helper, peer, target } = scene(2);
  const [first, second] = helper.inventory.filter(m => m.type === "deceiver");
  const fields = signalTargetId => ({ mode: "fixed", effect: "conceal", signalTargetId, concealBands: ["drive"] });
  const validate = command => S.validateCommands(w, "b", command, { assess: false });
  for (const perModule of [false, true]) {
    for (const id of ["self", helper.id, peer.id]) assert.equal(validate(issue(w, helper, fields(id), perModule)).valid, true);
    target.layer = 1;
    assert.throws(() => validate(issue(w, helper, fields(target.id), perModule)),
      e => e.issues.some(i => i.path.endsWith(".signalTargetId")));
    target.layer = 0;
    const childId = "b-ew-child";
    const draft = issue(w, helper, fields(childId), perModule);
    draft.reconfigure = [{ kind: "separate", shipId: helper.id, childId, moduleIds: [second.id] }];
    draft.groups.push({ shipIds: [childId], moduleMissions: { [second.id]: fields("self") } },
      { shipIds: [target.id], flight: { mode: "station", shipId: childId, offset: { x: 0, y: 10 } } });
    assert.equal(validate(draft).valid, true);
    const projected = Commands.projectTopology(w.ships.filter(s => s.side === "b"), draft);
    assert.equal(Commands.resolveOwnModule(Commands.resolveOwnHull(projected, childId).ship.inventory, second.id).module, second);
    assert.equal(Commands.resolveOwnModule(Commands.resolveOwnHull(projected, helper.id).ship.inventory, second.id).module, null);
    assert.ok(Commands.resolveOwnModule(Commands.resolveOwnHull(projected, helper.id).ship.inventory, first.id).module);
  }
});

test("ship and module inspection label fresh, stale and unresolved deceiver track epochs", () => {
  const Fleet = require("../fleet-intelligence.js");
  const { w, helper, peer } = scene(3);
  const modules = helper.inventory.filter(m => m.type === "deceiver");
  const ids = ["track-fresh", "track-stale", "track-missing"];
  w.time = 250;
  Fleet.settleBubbles(w);
  for (const [index, observedAt] of [246.25, 247, 248].entries()) {
    const id = ids[index];
    Fleet.receive(w, helper, { id, kind: "contact", originId: helper.id, observedAt, sentAt: 249,
      data: { id, kind: "track", layer: 0, ownerId: helper.id, epoch: observedAt, measurementEpoch: observedAt,
        deliveredAt: 249, x: origin + 300, y: 0, vx: 0, vy: 0 } }, { at: w.time });
  }
  const [jam, conceal, displace] = modules;
  const moduleMissions = {};
  for (const [m, effect, targetId, signalTargetId] of [[jam, "jam", ids[0], "self"],
    [conceal, "conceal", ids[1], peer.id], [displace, "displace", ids[2], "self"]])
    moduleMissions[m.id] = { effect, targetId, signalTargetId, mode: "track", width: 1, enabled: true };
  S.applyCommands(w, "b", { groups: [{ shipIds: [helper.id], moduleMissions }] }, { assess: false });
  const observation = S.observe(w, "b");
  observation.contacts = observation.contacts.filter(c => c.id !== ids[2]).map(c =>
    c.id === ids[1] ? { ...c, measurementEpoch: 40 } : c);
  const view = Play.commander(observation);
  const shipRows = Play.inspect(view, { kind: "ship", id: helper.id }).data.effectiveDeceivers;
  const freshness = ({ targetObservedAt, targetAgeSeconds, targetStatus, targetStale }) =>
    [targetObservedAt, targetAgeSeconds, targetStatus, targetStale];
  assert.deepEqual(shipRows.map(freshness), [
    [246.25, 3.8, "fresh", false], [40, 210, "stale", true], [null, null, "unresolved", true],
  ]);
  for (const [i, m] of modules.entries())
    assert.deepEqual(freshness(Play.inspect(view, { kind: "modules", id: m.id }).data.module.effectiveDeceiver), freshness(shipRows[i]));
});

test("a projecting module follows its hardware through a merge", () => {
  const { w, helper, peer } = scene();
  const mission = { effect: "project", mode: "fixed", heading: 1, signalTargetId: helper.id,
    bearingOffset: -.24, projectBands: ["shield"] };
  const moduleId = helper.inventory[0].id;
  S.applyCommands(w, "b", issue(w, helper, mission, true), { assess: false });
  S.Topology.merge(w, helper, peer);
  const moved = Commands.moduleSettings(peer, peer.inventory.find(m => m.id === moduleId));
  assert.deepEqual([moved.effect, moved.signalTargetId, moved.bearingOffset, moved.projectBands],
    ["project", "self", -.24, ["shield"]]);
});
