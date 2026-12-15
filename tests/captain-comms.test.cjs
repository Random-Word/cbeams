"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { collect, select, selector } = require("../captain-comms.js");
const own = ["a-1", "a-2", "a-3"].map(id => ({ id, name: id, alive: true, layer: 0, x: 0, y: 0, hp: 100 }));
const boundary = (time, { contacts = [], ships = {}, notices = [], hulls = own } = {}) =>
  ({ time, own: hulls, contacts, side: "a", turnReport: { startTime: time - 60, endTime: time, ships, notices } });
const receipt = type => ({ counts: { [type]: 1 } });
const track = (id, x, y, deliveredAt, kind = "track") => ({ id, kind, x, y, deliveredAt, layer: 0, bearing: Math.atan2(y, x) });

test("captain comms prefer material changes, report shielded fire, and cool recurring reports by hull", () => {
  const fire = { ships: { "a-1": receipt("combat-shield"), "a-2": receipt("combat-fire") } };
  const first = select(boundary(60, fire), boundary(0));
  assert.deepEqual(first.reports.map(r => r.spokenText), ["Under fire, shields holding.", "Engaging target."]);
  const second = select(boundary(120, fire), boundary(60, fire), first.memory);
  assert.equal(second.reports.length, 0);
  const lost = boundary(121, { ...fire, hulls: [{ ...own[0], hp: 90 }, own[1], { ...own[2], alive: false }] });
  const escalated = select(lost, boundary(120, fire), second.memory);
  assert.deepEqual(escalated.reports.map(r => r.kind), ["hull-lost", "damage"]);
  const next = select(boundary(130, fire), lost, escalated.memory);
  assert.deepEqual(next.reports.map(r => r.kind), ["under-fire"]);
  assert.equal(first.memory.perShip["a-1"].lastUnderFireAt, 60, "previous memory remains immutable");
});

test("captain comms break firing cooldown for a new actually engaged target", () => {
  const run = (now, label, previous, memory) => {
    const id = `contact-a-training-1-${label}`, view = boundary(now, { contacts: [track(id, 100, 0, now - 1)] });
    view.own = [{ ...own[0], fireControl: { startTime: now - 60,
      targets: [{ contactId: id, pulsesEmitted: 1, firstFireAt: now - 4, lastFireAt: now - 2 }] } }];
    return select(view, previous, memory);
  };
  const first = run(60, 4, boundary(0));
  assert.equal(first.reports[0].spokenText, "Engaging contact one four.");
  const prior = boundary(60, { contacts: [track("contact-a-training-1-4", 100, 0, 59)] });
  assert.equal(run(120, 4, prior, first.memory).reports.length, 0);
  assert.equal(run(120, 8, prior, first.memory).reports[0].spokenText, "Engaging contact one eight.");
});

test("first or materially novel delivered contacts get a fleet callout; routine notices stay silent", () => {
  const east = track("east", 100, 0, 40);
  const first = select(boundary(60, { contacts: [east] }), boundary(0));
  assert.deepEqual(first.reports.map(r => r.kind), ["new-contact"]);
  const current = boundary(120, { contacts: [east, track("north", 0, 100, 100)] });
  assert.equal(select(current, boundary(60, { contacts: [east] }), first.memory).reports.length, 0);
  const notices = [{ shipId: "a-1", type: "contact-acquired" }, { shipId: "a-2", reason: "reachable-contact" }];
  const together = boundary(240, { contacts: [east, track("close", 100, 50, 230)], notices });
  assert.equal(select(together, boundary(180, { contacts: [east] }), first.memory).reports.length, 0);
  const apart = boundary(240, { contacts: [east, track("novel", -100, 10, 230)] });
  assert.equal(select(apart, boundary(180, { contacts: [east] }), first.memory).reports[0].kind, "new-contact");
  const bearing = track("fixed", 100, 0, 170, "bearing"), fixed = track(bearing.id, 100, 0, 235);
  assert.equal(select(boundary(240, { contacts: [fixed] }),
    boundary(180, { contacts: [bearing] }), first.memory).reports.length, 0);
  assert.equal(select(boundary(240, { contacts: [{ ...fixed, id: "remap", x: -100, aliases: [bearing.id] }] }),
    boundary(180, { contacts: [bearing] }), first.memory).reports.length, 0);
  assert.equal(select(boundary(240, { contacts: [{ ...fixed, id: "near-bearing" }] }),
    boundary(180, { contacts: [bearing] }), first.memory).reports.length, 0);
  const localFix = { ...fixed, id: "first-for-a2", ownerId: "a-2" };
  assert.equal(select(boundary(120, { contacts: [{ ...localFix, deliveredAt: 100 }] }),
    boundary(60, { contacts: [{ ...east, ownerId: "a-1" }] }), first.memory).reports[0].shipId, "a-2");
  assert.equal(select(boundary(120, { contacts: [track("reacquired", 100, 0, 100)] }),
    boundary(60, { contacts: [{ ...east, stale: true }] }), first.memory).reports.length, 1);
});

test("captain watch callouts require an applied change, not just a decision count", () => {
  const view = boundary(60, { ships: { "a-1": receipt("captain-decision") },
    notices: [{ type: "captain-decision", shipId: "a-1", at: 5, activity: { applied: [] } }] });
  assert.equal(select(view, boundary(0)).reports.length, 0);
  view.turnReport.captainActivity = { "a-1": { entries: [{ at: 10, applied: ["systems:shield"] }] } };
  assert.equal(select(view, boundary(0)).reports[0].kind, "captain-decision");
});

test("status lookup resolves the selected delivered contact, not the first contact in the turn", () => {
  const [ship] = own, prior = track("known-sector", 100, 0, 170, "bearing");
  const near = { ...track("occupied", 100, 10, 230), ownerId: ship.id };
  const novel = { ...track("selected", 0, -100, 235), ownerId: ship.id };
  const other = { ...track("other-bubble", -100, 0, 236), ownerId: "a-2" };
  const view = boundary(240, { hulls: [ship], contacts: [near, novel, other] });
  const [row] = select(view, boundary(180, { hulls: [ship], contacts: [prior] })).reports;
  assert.equal(collect(view)[0].facts.targetId, near.id, "The server has no previous browser sector");
  assert.deepEqual(selector(row), { shipId: ship.id, kind: "new-contact", at: 235, contactId: novel.id });
  assert.deepEqual(collect(view, undefined, undefined, new Map([[ship.id, novel.id]])).map(selector), [selector(row)]);
  assert.deepEqual(collect(view, undefined, undefined, new Map([[ship.id, other.id]])), []);
});
