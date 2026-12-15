"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Encounter = require("../encounter-planner.js"), System = require("../system-model.js");
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");

const group = (shipIds, values = {}) => ({
  shipIds, x: 0, y: 0, vx: 0, vy: 0, spacingKm: 0, offsetSeconds: 0, ...values,
});
function fixture() {
  const w = System.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = System.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    plan.ships[0].modules = { drive: 2, capture: 1 };
    if (side === "a") plan.ships[1].modules = { drive: 1 };
    System.deploy(w, side, plan);
  }
  w.time = 100.01234;
  w.bodies[0].radius = 100;
  const [lead, wing] = w.ships;
  Object.assign(lead, { layer: 0, x: 6000, y: 0, vx: 0, vy: 1 });
  Object.assign(wing, { layer: 0, x: 6020, y: 35, vx: 0, vy: 1 });
  replaceDeliveredContacts(w, "a", [{ id: "track", ownerId: lead.id, kind: "track", epoch: 99,
    x: 6010, y: 10, vx: 0, vy: 1, positionSigma: 6, velocitySigma: .03 }]);
  const observation = System.observe(w, "a");
  const forecast = async (flights, horizon) => System.preview(w, "a", {
    duration: 60, groups: [...flights].map(([shipId, flight]) => ({ shipIds: [shipId], flight })),
  }, { horizon, localGeometry: true, mandatorySafety: false });
  const intent = { contactId: "track", ownerId: lead.id, after: 120, minCoast: 12.01, timeLocked: true,
    groups: [group([lead.id], { x: 118, y: -9, vx: 1, vy: .2 }),
      group([wing.id], { x: 78, y: 30, offsetSeconds: 11.35 })] };
  return { w, observation, intent, forecast };
}

test("projection uses the state epoch and retains unknown uncertainty; slots are centered in order", () => {
  const contact = { x: 3, y: -2, vx: 5, vy: -2, epoch: 2, stateEpoch: 8, positionSigma: 1, velocitySigma: .2 };
  const estimate = Encounter.project(contact, 10);
  assert.deepEqual([estimate.x, estimate.y, estimate.vx, estimate.vy], [13, -6, 5, -2]);
  assert.equal(Encounter.project(contact, 8).sigma, 1);
  assert.ok(estimate.sigma > 1);
  assert.equal(Encounter.project({ ...contact, velocitySigma: null }, 10).sigma, null);
  assert.equal(Encounter.project(contact, 7), null);
  const spaced = group(["z", "a", "m"], { x: 10, y: 2, vx: 3, vy: 4, spacingKm: 5 });
  assert.deepEqual(spaced.shipIds.map((_, i) => Encounter.slot(spaced, i)), [
    { x: 14, y: -1, vx: 3, vy: 4 }, { x: 10, y: 2, vx: 3, vy: 4 }, { x: 6, y: 5, vx: 3, vy: 4 },
  ]);
});

test("real ordinary gravity previews correct the route and verify exact stagger, coast and drive activity", async () => {
  const { w, observation, intent, forecast } = fixture();
  const inputs = structuredClone({ observation, intent });
  const calls = [];
  const { options } = await Encounter.solve({ observation, intent, forecast: async (flights, horizon) => {
    calls.push({ flights, horizon });
    return forecast(flights, horizon);
  } });
  const requested = options[0];
  assert.equal(requested.ok, true, JSON.stringify(requested.rows.map(r => [r.shipId, r.issue, r.positionError, r.velocityError])));
  assert.ok(calls.length > 3 && calls.length <= 12, "nonzero public gravity took a bounded correction");
  assert.ok(calls.every(call => call.horizon === 131.35 && call.flights.size === 2));
  assert.notDeepEqual(calls[0].flights, requested.flights, "the inertial seed was not used without correction");
  assert.equal(requested.coast >= intent.minCoast, true);
  assert.equal(options.some(option => option.after !== intent.after), false);
  for (const [index, row] of requested.rows.entries()) {
    assert.equal(row.at, observation.time + intent.after + intent.groups[index].offsetSeconds);
    assert.ok(row.path.points.some(point => Math.abs(point.time - row.at) < 1e-8));
    assert.ok(row.positionError < .1 && row.velocityError < .01);
    assert.ok(row.powered > 0 && row.deltaV > 0 && row.peak > 0);
    assert.equal(row.segments[0].from, observation.time);
    assert.equal(row.segments.at(-1).through, row.at);
    assert.equal(row.segments.at(-1).brightness, 0);
    assert.deepEqual(Object.keys(row.path).sort(), ["id", "points"], "do not return conditional detection estimates");
  }
  assert.ok(options.some(option => option.name === "Lower peak" && option.ok && option.peak < requested.peak));
  assert.ok(options.some(option => option.name === "Longer coast" && option.ok && option.coast > requested.coast));
  assert.deepEqual({ observation, intent }, inputs);
  assert.equal(w.time, observation.time, "planning does not advance the simulation");
});

test("a longer clock is offered only when unlocked, and drive caps are hard", async () => {
  const { observation, intent, forecast } = fixture();
  intent.groups.pop();
  intent.maxPeak = 0;
  intent.timeLocked = false;
  const { options } = await Encounter.solve({ observation, intent, forecast });
  assert.ok(options.some(option => option.after > intent.after));
  assert.ok(options.every(option => !option.ok && option.flights.size === 0));
  assert.equal(options[0].rows[0].peak, 0);
  const capped = await Encounter.solve({ observation, intent: { ...intent, maxPeak: 2.4, timeLocked: true }, forecast });
  assert.equal(capped.options[0].ok, true);
  assert.ok(capped.options[0].peak <= 2.4);
  const over = await Encounter.solve({ observation, intent: { ...intent, maxPeak: 2.4, timeLocked: true },
    forecast: async (...args) => {
      const value = await forecast(...args);
      value.paths[0].payloadEmissions.rows.find(row => row.thrustOnSeconds > 0).peakForce = .8;
      return value;
    } });
  assert.equal(over.options[0].ok, false, "do not verify the cap from commanded power alone");
  assert.match(over.options[0].rows[0].issue, /peak drive cap/);
});

test("members of one group reach distinct relative slots using their own drives", async () => {
  const { observation, intent, forecast } = fixture();
  intent.groups = [group(["a-2", "a-1"], { x: 118, y: -9, vx: 1, spacingKm: 16 })];
  const { options: [requested] } = await Encounter.solve({ observation, intent, forecast });
  assert.ok(requested.ok, requested.issue);
  const [wing, lead] = requested.rows;
  assert.deepEqual([wing.shipId, lead.shipId], ["a-2", "a-1"]);
  assert.ok(Math.abs((lead.y - wing.y) - 16) < .1);
  assert.notDeepEqual(requested.flights.get(wing.shipId), requested.flights.get(lead.shipId));
});

test("scope, fresh evidence, same layer, unique hulls and grid are checked before forecasting", async () => {
  const { observation, intent } = fixture();
  const one = observation.contacts.find(c => c.id === intent.contactId);
  const cases = [
    [{ ...observation, contacts: [{ ...one, suspect: true }] }, intent, /fresh/],
    [{ ...observation, contacts: [{ ...one, measurementEpoch: observation.time - 181 }] }, intent, /fresh/],
    [{ ...observation, contacts: [{ ...one, deliveredAt: observation.time + .1 }] }, intent, /fresh/],
    [{ ...observation, contacts: [one, { ...one, ownerId: "other" }] }, { ...intent, ownerId: undefined }, /ambiguous/],
    [observation, { ...intent, ownerId: "other" }, /picture/],
    [observation, { ...intent, groups: [group(["a-1", "a-1"])] }, /distinct/],
    [observation, { ...intent, after: 12.01 }, /0.05-second/],
    [observation, { ...intent, groups: [group(["a-1"], { offsetSeconds: -121 })] }, /staggered/],
    [{ ...observation, own: observation.own.map(ship => ({ ...ship, layer: 1 })) }, intent, /layer/],
  ];
  for (const [view, request, issue] of cases) {
    let called = false;
    const { options: [result] } = await Encounter.solve({ observation: view, intent: request, forecast: async () => { called = true; } });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    assert.match(result.issue, issue);
  }
});

test("it never substitutes nearby epochs or missing drive receipts, and aborts a pending forecast", async () => {
  const { observation, intent, forecast } = fixture();
  for (const [edit, issue] of [
    [value => { value.paths = value.paths.filter(path => path.id !== "a-1"); }, /no preview path/],
    [value => { value.paths[0].failure = { message: "Surface impact" }; }, /Surface impact/],
    [value => { value.paths[0].points = value.paths[0].points.filter(p => Math.abs(p.time - observation.time - intent.after) > 1e-8); }, /No exact/],
    [value => { delete value.paths[0].payloadEmissions; }, /drive activity/],
    [value => { value.end -= 15; }, /ended before/],
  ]) {
    const { options: [result] } = await Encounter.solve({ observation, intent, forecast: async (...args) => {
      const value = await forecast(...args);
      edit(value);
      return value;
    } });
    assert.equal(result.ok, false);
    assert.equal(result.flights.size, 0);
    assert.match(result.rows[0].issue, issue);
  }
  const cancelled = new AbortController();
  const pending = Encounter.solve({ observation, intent, signal: cancelled.signal,
    forecast: async (_flights, _horizon, signal) => {
      assert.equal(signal, cancelled.signal);
      cancelled.abort();
      return new Promise(() => {});
    } });
  await assert.rejects(pending, { name: "AbortError" });
});
