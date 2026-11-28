"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), Bind = require("../pattern-bind.js"), Fleet = require("../fleet-intelligence.js");
const Instances = require("../pattern-instance.js"), State = require("../play-state.js");
const Commands = require("../play-commands.js");
const { lower } = require("../pattern-compile.cjs");
const { writeSave, restoreSave } = require("../boundary-store.cjs");
const F = require("./fixtures/pattern-sortie.cjs");
const options = { assess: false, diagnostics: false, combatWarnings: false };
function setup(bundle = F.linkedBundle()) {
  const w = F.world(), draft = F.standing(w, "a"), plan = F.sortie(w, 28, draft, lower(bundle));
  S.applyCommands(w, "a", Bind.expand(draft, plan, w), options);
  const lead = w.ships[0], children = plan.slots.map(slot => w.ships.find(s => s.id === slot.childId));
  for (const [i, child] of children.entries()) {
    child.x += plan.slots[i].flight.offset.x;
    child.y += plan.slots[i].flight.offset.y;
  }
  Fleet.settleBubbles(w);
  return { w, lead, children };
}
function track(w, lead, dx, observationId = 1, warhead = false) {
  const picture = Fleet.ensure(lead), id = "shared-track";
  picture.contacts[id] = { id, kind: "track", layer: lead.layer, x: lead.x + dx, y: lead.y, vx: 0, vy: 0,
    epoch: w.time, deliveredAt: w.time, observationId, positionSigma: 2,
    ...(warhead ? { bands: { warhead: { epoch: w.time, snr: 12, confidence: .9, presentEpoch: w.time, presentConfidence: .9 } } } : {}) };
  Fleet.storeContact(picture, picture.contacts[id]);
  return id;
}
const runtime = () => S.Captains.createRuntime();
async function review(w, at, r = runtime(), context = {}) {
  w.time = at;
  return S.Captains.review(w, S, r, null, context);
}
const settings = (ship, kind) => Commands.moduleSettings(ship, ship.inventory.find(m => m.type === kind));
const cueModes = children => children.map(s => [settings(s, "sensor").mode, settings(s, "deceiver").mode, s.systems.laser.enabled]);

test("the lead cues the nearest pair in a later cohort; crossing band evidence leaves their deceivers outward", async () => {
  const { w, lead, children } = setup(), r = runtime();
  track(w, lead, 265);
  const cohort = await review(w, 0, r, { deferApply: true });
  assert.equal(w.fleetRadio?.addressed?.length || 0, 0);
  assert.ok(children.every(s => settings(s, "sensor").mode === "fixed"));
  S.Captains.applyReview(w, S, cohort);
  assert.equal(w.fleetRadio.addressed.length, 2);
  const before = children.map(s => s.patternSlot.revision);
  await review(w, .25, r);
  assert.deepEqual(children.map(s => s.patternSlot.revision), before);
  await review(w, 1, r);
  assert.deepEqual(cueModes(children), [
    ["track", "track", false], ["track", "track", false], ["fixed", "fixed", false], ["fixed", "fixed", false],
  ]);
  const view = S.observe(w, "a");
  assert.equal(view.own.find(s => s.id === children[0].id).pattern.link, "cued");
  assert.equal(view.own.find(s => s.id === children[1].id).patternSlot, undefined);
  const receiver = State.captain(S.Captains.observation(w, S, children[2]));
  assert.equal(State.inspect(receiver, { kind: "ship", facet: "pattern" }).data.slot.link, "baseline");
  assert.equal(receiver.source.intelligence.messages.length, 0);
  assert.equal(S.observe(w, "b").patternInstances, undefined);
  w.time = 15;
  track(w, lead, 244, 2, true);
  await review(w, 15, r);
  await review(w, 16, r);
  assert.deepEqual(cueModes(children).slice(0, 2), [["track", "fixed", false], ["track", "fixed", false]]);
  assert.equal(settings(children[0], "sensor").width, .4);
  assert.equal(settings(children[0], "sensor").active, false);
  assert.equal(children[0].captain.doctrineState.memo.reads.time, undefined);
  assert.equal(children[0].systems.laser.targetId, "shared-track");
  await review(w, 76, r);
  assert.ok(children.every(s => settings(s, "sensor").mode === "fixed" && s.systems.laser.enabled === false));
});

test("bubble changes, issuer loss, revocation and sequence order preserve causal receiver authority", async () => {
  const { w, lead, children: [ne, nw, se] } = setup();
  track(w, lead, 260);
  await review(w, 0);
  const mail = w.fleetRadio.addressed[0].intent;
  const away = ne.x + 1e6;
  ne.x = away;
  await review(w, 1);
  assert.equal(ne.patternSlot.link.status, "link-stale");
  assert.equal(nw.patternSlot.link.status, "cued");
  assert.equal(se.patternSlot.link.incoming.cue.seq, 0);
  assert.equal(Fleet.sendAddressed(w, mail, 2), false);
  ne.x = away - 1e6;
  await review(w, 2);
  assert.equal(ne.patternSlot.link.status, "baseline");
  const send = (intent, readyAt) => assert.equal(Fleet.sendAddressed(w, intent, readyAt), true);
  send({ ...mail, seq: 4 }, 3);
  send({ ...mail, seq: 2, template: "clear-cue" }, 4);
  send({ ...mail, seq: 4, template: "clear-cue" }, 4);
  send({ ...mail, seq: 5, template: "clear-cue", generation: 0 }, 4);
  send({ ...mail, seq: 6, template: "clear-cue", expiresAt: 4 }, 4);
  const grant = w.patterns.instances[0].links.grants.find(g => g.recipient === ne.id && g.fieldMask[0] === "cue");
  grant.ended = true;
  await review(w, 4);
  assert.equal(ne.patternSlot.link.status, "cued", "private orders do not read a live issuer grant");
  assert.equal(ne.patternSlot.link.incoming.cue.seq, 4);
  send({ ...mail, seq: 7, template: "revoke", operand: { field: "cue" } }, 5);
  await review(w, 5);
  assert.equal(settings(ne, "sensor").mode, "fixed");
  send({ ...mail, seq: 8 }, 6);
  await review(w, 6);
  assert.equal(ne.patternSlot.link.incoming.cue.seq, 7);
  assert.equal(settings(ne, "sensor").mode, "fixed");
  lead.alive = false;
  await review(w, 7);
  assert.equal(nw.patternSlot.link.status, "link-stale");
  assert.equal(settings(nw, "sensor").mode, "fixed");
  assert.equal(w.patterns.instances[0].links.grants.filter(g => g.issuerHull === lead.id && !g.ended).length, 0);
});

test("addressed posture obeys switch dwell, expires to baseline, and resume-slot restores the bound station", async () => {
  const b = F.linkedBundle(), p = b.roles[1].program;
  p.rows.push({ key: "wide", when: { kind: "default" }, subject: { kind: "self" },
    writes: [{ system: "sensor", aim: { kind: "outward" }, width: 3 }] });
  p.doctrines.push({ key: "wide", rows: ["wide"] });
  const { w, lead, children: [child] } = setup(b), instanceId = w.patterns.instances[0].id;
  const send = (template, ttlSeconds) => S.applyCommands(w, "a", { ...F.standing(w, "a"),
    patternDirectives: [{ instanceId, issuerHull: lead.id, recipientPath: ["ne"], template, ttlSeconds }] }, options);
  await review(w, 0);
  send("set-posture:wide", 35);
  await review(w, 1);
  assert.equal(settings(child, "sensor").width, 2 * Math.PI);
  await review(w, 30);
  assert.equal(settings(child, "sensor").width, 3);
  await review(w, 35);
  assert.equal(settings(child, "sensor").width, 2 * Math.PI);
  S.applyCommands(w, "a", { groups: [{ shipIds: [child.id], flight: { mode: "coast" } }] }, { ...options, captain: true });
  send("resume-slot", 10);
  await review(w, 36);
  assert.equal(child.flight.mode, "station");
  assert.equal(child.flight.shipId, lead.id);
});

test("only sealed templates can recall; the receiver hook and its acknowledgement survive a boundary write", async t => {
  const b = F.linkedBundle(), { w, lead, children: [child] } = setup(b);
  const dir = path.join(".test-work", "pattern-links", crypto.randomUUID());
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const instance = w.patterns.instances[0], directive = { instanceId: instance.id, issuerHull: lead.id,
    recipientPath: ["ne"], template: "recall", ttlSeconds: 30 };
  assert.throws(() => S.applyCommands(w, "a", { ...F.standing(w, "a"), patternDirectives: [
    { ...directive, recipientPath: ["picket-ne"] },
  ] }, options), { code: "INVALID_COMMAND" });
  Fleet.transmit(w, S, lead, "message", { text: `${child.name}: recall`, from: lead.id, to: child.id }, [child.id]);
  await review(w, 0);
  assert.equal(child.patternSlot.link.incoming.flight.seq, 0);
  w.time = 15;
  track(w, lead, 260);
  await review(w, 15);
  S.applyCommands(w, "a", { ...F.standing(w, "a"), patternDirectives: [directive] }, options);
  const reference = await writeSave(dir, { world: w }, 1);
  const restored = (await restoreSave(dir, reference)).world;
  Instances.restore(restored);
  const calls = [];
  const acceptRecall = S.acceptPatternRecall;
  t.after(() => { S.acceptPatternRecall = acceptRecall; });
  S.acceptPatternRecall = (world, event) => { calls.push([world, event]); return true; };
  const nowChild = restored.ships.find(s => s.id === child.id);
  await review(restored, 16);
  await review(restored, 17);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].ship, nowChild);
  assert.equal(calls[0][1].intent.commanderStaged, true);
  const [recall] = S.observe(restored, "a").patternInstances[0].grants.filter(g => g.recall);
  assert.equal(recall.recall.status, "applied");
  assert.equal(nowChild.patternSlot.link.incoming.cue.seq, 1);
  assert.equal(settings(nowChild, "sensor").mode, "track");
  assert.equal(restored.patterns.instances[0].links.coordinators[0].state.pair.reassignAt, 30);
});

test("commander settings win and physical transfers do not confer pattern authority or provider access", async () => {
  const { w, lead, children: [ne, nw] } = setup(), calls = [];
  const r = S.Captains.createRuntime({ strategy: { id: "counting", version: "1",
    capabilities: { choice: true, conversation: true }, async decide(packet) {
      calls.push(packet.own.id); return { kind: "continue" };
    } } });
  track(w, lead, 260);
  await review(w, 0, r);
  await review(w, 1, r);
  const sensor = ne.inventory.find(m => m.type === "sensor").id;
  const edited = { ...F.standing(w, "a"), continue: F.standing(w, "a").continue.filter(id => id !== ne.id),
    groups: [{ shipIds: [ne.id], systems: { sensor: { mode: "off" }, laser: { enabled: false } } }] };
  S.applyCommands(w, "a", edited, options);
  await review(w, 2, r);
  assert.equal(settings(ne, "sensor").mode, "off");
  assert.equal(settings(ne, "deceiver").mode, "track");
  assert.equal(ne.systems.laser.enabled, false);
  const other = w.ships.find(s => s.id === "a-1");
  Object.assign(other, { x: ne.x, y: ne.y, vx: ne.vx, vy: ne.vy, layer: ne.layer });
  const LocalFleet = require("../local-fleet.js");
  LocalFleet.join(w, ne, other);
  LocalFleet.before(w, S.RULES);
  w.time += 10;
  LocalFleet.step(w, 10, S.RULES);
  S.applyCommands(w, "a", { ...F.standing(w, "a"), reconfigure: [
    { kind: "transfer", shipId: ne.id, targetId: other.id, moduleIds: [sensor] },
  ] }, options);
  lead.inventory.find(m => m.type === "shield").hp = 0;
  nw.inventory.find(m => m.type === "laser").hp = 0;
  await review(w, 13, r);
  assert.equal(other.patternSlot, undefined);
  assert.equal(other.inventory.find(m => m.id === sensor)?.id, sensor);
  assert.ok(calls.includes(lead.id));
  assert.ok(calls.every(id => !id.startsWith("a-picket-")));
});

test("nested kits split from the original carrier, and a failed optional subtree releases its lead", () => {
  const b = F.linkedBundle(), [root, child] = b.nodes;
  const picket = root.members[0];
  root.members = [picket, { ...root.members[1], part: { kind: "role", role: "picket" } }];
  root.members[0].required = false;
  root.coordinator[0].members.keys = ["ne", "nw"];
  root.formations[0].slots.length = 2;
  child.members = [{ key: "inner", part: { kind: "role", role: "picket" }, required: true,
    link: { verbs: ["cue", "clear-cue"] } }];
  child.formations[0].slots = [{ member: "inner", forwardKm: 30, lateralKm: 0 }];
  const lowered = lower(b), w = F.world(), lead = w.ships[0], plan = F.sortie(w, 28, F.standing(w, "a"), lowered);
  assert.deepEqual(plan.slots.map(s => s.member), ["ne", "ne/inner", "nw"]);
  const expanded = Bind.expand(F.standing(w, "a"), plan, w);
  assert.ok(expanded.reconfigure.every(row => row.shipId === lead.id));
  assert.equal(new Set(expanded.reconfigure.flatMap(row => row.moduleIds)).size, 12);
  S.applyCommands(w, "a", expanded, options);
  assert.equal(w.ships.find(s => s.id === plan.slots[1].childId).flight.shipId, plan.slots[0].childId);
  const short = F.world();
  short.ships[0].inventory.filter(m => m.type === "sensor").slice(2).forEach(m => { m.hp = 0; });
  const omitted = F.sortie(short, 28, F.standing(short, "a"), lowered);
  assert.deepEqual(omitted.omissions, ["ne"]);
  assert.deepEqual(omitted.slots.map(s => s.member), ["nw"]);
  assert.equal(omitted.remainder.length, short.ships[0].inventory.length - 4);
});

test("addressed nested recalls release the gated departure only after both physical merges", async () => {
  const w = F.world(), lead = w.ships[0], b = F.linkedBundle(), [root, child] = b.nodes;
  root.recall = { beforeLeadFlight: "recall", timeoutSeconds: 100 };
  root.members.length = root.formations[0].slots.length = 1;
  root.coordinator[0].members = { kind: "explicit", keys: ["ne"] };
  child.members = [{ key: "inner", part: { kind: "role", role: "picket" }, required: true,
    link: { verbs: ["recall"] } }];
  child.formations[0] = { ...child.formations[0], frame: { kind: "map", angleRad: Math.PI / 2 },
    approach: { ...child.formations[0].approach, timeoutSeconds: 120 },
    slots: [{ member: "inner", forwardKm: 30, lateralKm: 0 }] };
  S.applyCommands(w, "a", { groups: [{ shipIds: [lead.id], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 5 }, { mode: "burn", heading: 0, power: .5, duration: 20 },
  ] } }] }, options);
  const draft = F.standing(w, "a"), plan = F.sortie(w, 28, draft, lower(b));
  S.applyCommands(w, "a", Bind.expand(draft, plan, w), options);
  const [parent, leaf] = plan.slots.map(({ childId }) => w.ships.find(s => s.id === childId));
  const gate = lead.patternDeparture, instanceId = gate.instanceId;
  assert.equal(leaf.patternSlot.station.leadId, parent.id);
  assert.equal(leaf.patternSlot.station.frame.angleRad, Math.PI / 2);
  assert.equal(leaf.patternSlot.station.deadline, 120);
  assert.equal(parent.patternSlot.station.deadline, 600);
  assert.equal(gate.status, "awaiting-recall");
  Fleet.settleBubbles(w);
  S.applyCommands(w, "a", { ...F.standing(w, "a"), patternDirectives: [["ne"], ["ne", "inner"]].map(recipientPath => ({
    instanceId, issuerHull: lead.id, recipientPath, template: "recall", ttlSeconds: 30,
  })) }, options);
  assert.equal(leaf.docking, undefined);
  await review(w, .5);
  assert.equal(leaf.docking.targetId, parent.id);
  assert.equal(parent.docking, undefined);
  const steps = until => {
    while (w.time < until) S.afterStep(w, S.scoringStep(w, Math.min(.25, until - w.time)));
  };
  const released = () => w.events.filter(e => e.type === "pattern-departure-released");
  steps(10.5);
  assert.equal(parent.docking.targetId, lead.id);
  assert.equal(parent.docking.dwell, 0);
  assert.equal(released().length, 0);
  steps(20.5);
  assert.deepEqual(w.events.filter(e => e.type === "groups-merged").map(e => [e.shipId, e.targetId, e.time]),
    [[leaf.id, parent.id, 10.5], [parent.id, lead.id, 20.5]]);
  assert.equal(lead.flightProgress.startedAt, 20.5);
  steps(25);
  assert.deepEqual(released().map(e => e.time), [20.5]);
});

test("commander release supersedes an addressed recall still in processing", async () => {
  const { w, lead, children: [child] } = setup(), instanceId = w.patterns.instances[0].id;
  S.applyCommands(w, "a", { ...F.standing(w, "a"), patternDirectives: [{
    instanceId, issuerHull: lead.id, recipientPath: ["ne"], template: "recall", ttlSeconds: 30,
  }] }, options);
  w.time = .25;
  S.applyCommands(w, "a", { ...F.standing(w, "a"), patternRecalls: [{ instanceId, action: "release" }] }, options);
  await review(w, .5);
  assert.equal(child.docking, undefined);
  await review(w, 1);
  const grant = S.observe(w, "a").patternInstances[0].grants.find(g => g.recall);
  assert.equal(grant.recall.status, "rejected");
});
