"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Commands = require("../play-commands.js");
const Play = require("../play-state.js");
const Tools = require("../order-tool-registry.cjs");
const System = require("../system-model.js");

const scales = [1, .2, .04, .008];
const gates = scales.slice(1).flatMap((_, layer) => ["near", "far"].flatMap((side, i) => {
  const id = `${side}-${layer}`, anchor = { x: i ? 1000 : 100, y: 0 };
  return [{ id, layer, toLayer: layer + 1, anchor }, { id, layer: layer + 1, toLayer: layer, anchor }];
}));
const destinations = route => route.steps.map(s => s.toLayer);
const target = { x: 1000, y: 0, layer: 0 };
const ownShip = { id: "a-1", layer: 0, x: 100, y: 0, inventory: [{ type: "drive", hp: 1 }] };
const edit = (preset, context) => Commands.compose({ phase: "orders", command: { groups: [] } },
  { shipId: ownShip.id, patch: { flightPreset: preset } }, { ...context, own: context.own ?? [ownShip] }).command.groups[0].flight;

test("leaving track mode clears inherited pins without discarding explicit targets or other settings", () => {
  const pinned = { mode: "track", targetId: "old", targetIds: ["old", "backup"], pinExpiresAt: 50, enabled: false };
  const written = [];
  assert.deepEqual(Commands.mergeMission(pinned, { mode: "auto" }, field => written.push(field)),
    { mode: "auto", targetId: null, targetIds: null, pinExpiresAt: null, enabled: false });
  assert.deepEqual(new Set(written), new Set(["mode", "targetId", "targetIds", "pinExpiresAt"]));
  const { targetIds, ...sensor } = pinned;
  assert.deepEqual(Commands.mergeMission({ ...sensor, groups: [{ id: "group", ...sensor }] }, { mode: "fixed" }).groups,
    [{ id: "group", mode: "fixed", targetId: null, pinExpiresAt: null, enabled: false }]);
  assert.deepEqual(Commands.mergeMission(pinned, { enabled: true }), { ...pinned, enabled: true });
  assert.deepEqual(Commands.mergeMission(pinned, { mode: "track", targetIds: ["new"], pinExpiresAt: 100 }),
    { ...pinned, targetId: "new", targetIds: ["new"], pinExpiresAt: 100 });
  assert.equal(Commands.mergeMission(pinned, { mode: "fixed", targetId: "explicit" }).targetId, "explicit");

  const ship = { id: "a-1", inventory: [{ id: "laser-1", type: "laser", hp: 10, mission: pinned }] };
  assert.deepEqual(Play.laserIntents(ship, { groups: [{ shipIds: [ship.id], moduleMissions: { "laser-1": { mode: "auto" } } }] }),
    [{ moduleIds: ["laser-1"], mode: "auto", targetId: null, targetIds: null, enabled: false }]);
});

test("reviewed patterns ignore other hulls and accept only additive fleet briefs on their own hulls", () => {
  const before = { duration: 60, groups: [{ shipIds: ["a-1", "a-2"], flight: { mode: "coast" } }],
    continue: ["a-3"] };
  const after = { duration: 120, groups: [{ shipIds: ["a-1"], flight: { mode: "coast" }, briefing: "Withdraw if damaged." },
    { shipIds: ["a-3"], briefing: "Watch the carrier." }], hold: ["a-2"],
    reconfigure: [{ kind: "dock", shipId: "a-4", targetId: "a-2" }] };
  const conflict = (command, fleetBrief) => Commands.patternParticipantConflict(before, command, ["a-1", "a-3"], { fleetBrief });
  assert.equal(conflict(after, false), true, "ordinary participant briefs change the draft");
  assert.equal(conflict(after, true), false, "an additive fleet brief can replace a continue");
  assert.equal(conflict({ ...after, continue: ["a-1"] }, true), true);
  assert.equal(conflict({ ...after, reconfigure: [{ ...after.reconfigure[0], targetId: "a-3" }] }, true), true);
});

test("public routing finds direct travel, ascent, descent and each deeper fold shortcut", () => {
  const options = { layerScales: scales };
  for (const [maxHops, sequence, distance] of [
    [0, [], 900], [2, [1, 0], 180], [4, [1, 2, 1, 0], 36], [6, [1, 2, 3, 2, 1, 0], 7.2],
  ]) {
    const [best] = Commands.gatewayRoutes(gates, ownShip, 0, target, { ...options, maxHops });
    assert.deepEqual(destinations(best), sequence);
    assert.ok(Math.abs(best.total - distance) < 1e-8);
    assert.equal(best.total, best.distance + best.finalDistance);
    assert.equal(new Set(best.steps.map(s => s.nodeId)).size, best.steps.length);
  }
  const [ascent] = Commands.gatewayRoutes(gates, ownShip, 0, { x: 4, y: 0, layer: 2 }, options);
  assert.deepEqual(destinations(ascent), [1, 2]);
  const [descent] = Commands.gatewayRoutes(gates, { x: .8, y: 0 }, 3, target, options);
  assert.deepEqual(destinations(descent), [2, 1, 0]);
  const [timed] = Commands.gatewayRoutes(gates, ownShip, 0, { ...target, x: 1025 },
    { ...options, powered: { acceleration: 1, maxSpeed: 100 } });
  assert.equal(timed.finalDistance, 25);
  assert.ok(Math.abs(timed.seconds - Math.sqrt(2 * (7.2 + 25))) < 1e-8);
  assert.deepEqual(Commands.gatewayRoutes(gates.slice(0, 1), ownShip, 0, null,
    { ...options, toLayer: 1 }), [], "an unpaired endpoint cannot translate");
});

test("standard public layout supports local direct travel, descent, ascent and a fold shortcut", () => {
  const endpoints = System.Space.SCALES.flatMap((_, n) => System.Space.gateways(n));
  const find = (layer, id) => endpoints.find(g => g.layer === layer && g.id === id);
  const start = find(0, "gate-0-1-2-0"), end = find(0, "gate-0-1-2-4");
  assert.deepEqual(destinations(Commands.gatewayRoutes(endpoints, start, 0, start)[0]), []);
  assert.deepEqual(destinations(Commands.gatewayRoutes(endpoints, start, 0, end, { maxHops: 2 })[0]), [1, 0]);
  assert.deepEqual(destinations(Commands.gatewayRoutes(endpoints, start, 0, end)[0]), [1, 2, 1, 0]);
  const upper = find(2, "gate-1-2-2-0");
  assert.deepEqual(destinations(Commands.gatewayRoutes(endpoints, start, 0, upper, { maxHops: 2 })[0]), [1, 2]);
  assert.deepEqual(destinations(Commands.gatewayRoutes(endpoints, upper, 2, start, { maxHops: 2 })[0]), [1, 0]);
});

test("capture approach accepts explicit and automatic fold chains but cargo cannot translate", () => {
  const bodyId = "site", preset = { kind: "capture-approach", bodyId, capture: false };
  const context = { bodies: [{ ...target, id: bodyId, radius: 10, mu: 1 }], gateways: gates, layerScales: scales };
  for (const [gateways, layers] of [
    [["near-0", "far-0"], [1, 0]], [["near-0", "near-1", "far-1", "far-0"], [1, 2, 1, 0]],
  ]) {
    const flight = edit({ ...preset, gateways }, context);
    assert.deepEqual(flight.legs.slice(0, -1).map(l => l.toLayer), layers);
    assert.equal(flight.legs.at(-1).mode, "orbit");
  }
  const auto = edit({ ...preset, viaGateways: true }, context);
  assert.deepEqual(auto.legs.slice(0, -1).map(l => l.toLayer), [1, 2, 3, 2, 1, 0]);
  const limited = edit({ ...preset, viaGateways: true }, { ...context, rules: { maxFlightHorizon: 60000 } });
  assert.deepEqual(limited.legs.slice(0, -1).map(l => l.toLayer), [1, 2, 1, 0]);
  assert.throws(() => edit({ ...preset, gateways: ["near-0"] }, context), /ends in layer 1, not layer 0/);
  assert.throws(() => edit({ ...preset, gateways: ["near-1", "far-0"] }, context), /not a public adjacent-layer gateway from layer 0/);
  assert.throws(() => edit({ ...preset, viaGateways: true }, { ...context, own: [{ ...ownShip, cargoCount: 1 }] }),
    /cargo carriers cannot translate/);
});

test("powered public route estimates use the same four-layer graph and annotate step epochs", () => {
  const ship = { ...ownShip, vx: 10, vy: 0, acceleration: .5, maxSpeed: 100 };
  const bodies = [{ ...target, id: "site", radius: 5 }];
  const time = 25, view = { time, bodies, relic: { ownCargo: [] },
    rules: { captureAltitude: 5 }, source: { gateways: gates, layerScales: scales } };
  const [route] = Play.publicRoutes(view, ship, "site").routes;
  assert.deepEqual(destinations(route), [1, 2, 3, 2, 1, 0]);
  assert.equal(route.eta, time + route.transitSeconds);
  assert.equal(route.steps.at(-1).eta, route.eta, "the route exits at the target");
  assert.ok(route.steps.every((step, i) => step.eta >= (route.steps[i - 1]?.eta ?? time)));
});

test("powered public routes and automatically plotted FTL transit prefer L2 across the diameter and L1 on a quarter chord", t => {
  const layerScales = System.Space.SCALES, gateways = layerScales.flatMap((_, n) => System.Space.gateways(n));
  const ship = { ...ownShip, x: 3250000, vx: 0, vy: 0, acceleration: .66, maxSpeed: 600 };
  for (const [sector, expectedLayer] of [[4, 2], [2, 1]]) {
    const exit = gateways.find(g => g.layer === 0 && g.id === `gate-0-1-2-${sector}`);
    const body = { id: "site", x: exit.x, y: exit.y, radius: 0 };
    const rules = { captureAltitude: 0 }, view = { time: 0, bodies: [body], relic: { ownCargo: [] },
      rules, source: { gateways, layerScales } };
    const { routes } = Play.publicRoutes(view, ship, body.id);
    const depth = route => Math.max(0, ...destinations(route));
    const l1 = routes.find(r => depth(r) === 1), l2 = routes.find(r => depth(r) === 2);
    assert.equal(depth(routes[0]), expectedLayer);
    assert.equal(l1.exitNodeId, exit.id);
    assert.equal(l2.exitNodeId, exit.id);
    if (sector === 4) {
      assert.deepEqual(l2.steps.map(s => s.nodeId), ["gate-0-1-2-0", "gate-1-2-1-0", "gate-1-2-1-4", "gate-0-1-2-4"]);
      assert.ok(l2.transitSeconds < l1.transitSeconds * .6);
      assert.ok(l2.transitSeconds > 1600 && l2.transitSeconds < 1800);
    } else {
      assert.ok(l1.transitSeconds < l2.transitSeconds);
      assert.ok(l1.transitSeconds > 2300 && l1.transitSeconds < 2500);
      const spokeIds = new Set(["gate-0-1-2-0", "gate-1-2-1-0", "gate-1-2-1-2", exit.id]);
      const radialL2 = Commands.gatewayRoutes(gateways.filter(g => spokeIds.has(g.id)), ship, 0, body,
        { powered: ship }).find(r => depth(r) === 2);
      assert.ok(radialL2.seconds > 2700 && radialL2.seconds < 3000, "two 45-degree turns add travel time");
      t.diagnostic(`Ring 2 quarter chord via the two middle spokes: L2 ${radialL2.seconds.toFixed(2)} s.`);
    }
    const flight = edit({ kind: "ftl-transit", point: { x: body.x, y: body.y } }, { own: [ship], gateways, layerScales, rules });
    assert.deepEqual(flight.legs.filter(l => l.mode === "translate").map(l => l.nodeId), routes[0].steps.map(s => s.nodeId));
    t.diagnostic(`Ring 2 sector 0→${sector}: L1 ${l1.transitSeconds.toFixed(2)} s; L2 ${l2.transitSeconds.toFixed(2)} s.`);
  }
});

test("FTL transit expands into editable translate, waypoint, orbit or coast legs", () => {
  const preset = { kind: "ftl-transit" }, context = { gateways: gates, layerScales: scales };
  const automatic = edit({ ...preset, point: { x: .8, y: 0, layer: 3 } }, context);
  assert.deepEqual(automatic.legs.slice(0, -1).map(l => l.toLayer), [1, 2, 3]);
  assert.deepEqual(automatic.legs.at(-1).point, { x: .8, y: 0, vx: 0, vy: 0, layer: 3 });
  Commands.validate(automatic, Commands.flight);
  const explicit = edit({ ...preset, gateways: ["near-0", "near-1", "far-1", "far-0"], finalLeg: "coast", transitTimeout: 75 }, context);
  assert.deepEqual(explicit.legs.map(l => [l.mode, l.toLayer, l.timeout]), [
    ["translate", 1, 75], ["translate", 2, 75], ["translate", 1, 75], ["translate", 0, 75], ["coast", undefined, undefined],
  ]);
  const approach = edit({ ...preset, bodyId: "site" }, { ...context, bodies: [{ ...target, id: "site" }] });
  assert.equal(approach.legs.at(-1).mode, "orbit");
  assert.throws(() => edit({ ...preset, toLayer: 1 }, { ...context, own: [{ ...ownShip, inventory: [{ type: "drive", hp: 0 }] }] }),
    /operational propulsion/);
  assert.throws(() => edit({ ...preset, toLayer: 1 }, { ...context, own: [{ ...ownShip, cargoModules: ["a-1:capture-1"] }] }), /no cargo/);
});

test("commander editor accepts unified maneuvers and rejects retired actions", () => {
  const { [Tools.coreNames.commander]: editor } = Tools.planning({ advanced: true });
  const { steps } = editor.decode({ snapshotId: "test", changes: [
    { hulls: ["a-1"], actions: [{ action: "ftl-transit", point: { x: .8, y: 0, layer: 3 } }] },
    { hulls: ["a-2"], actions: [{ action: "escape" }] },
  ] });
  assert.deepEqual(steps[0].patch.flightPreset, { kind: "ftl-transit", point: { x: .8, y: 0, layer: 3 } });
  assert.deepEqual(steps[1].patch.flight, { mode: "escape" });
  for (const action of ["evasive-preset", "escape-clear", "terminal", "coast-then-strike", "match-site-velocity",
    "brake-then-station", "preset", "brief", "jamming", "damage-response"]) {
    assert.throws(() => editor.decode({ snapshotId: "test", changes: [{ hulls: ["a-1"], actions: [{ action }] }] }),
      error => error.issues[0].path.endsWith(".action") && !error.issues[0].allowedValues.includes(action));
  }
  assert.throws(() => editor.decode({ snapshotId: "test", changes: [
    { actions: [{ action: "transfer", shipId: "a-1", targetId: "a-2", moduleIds: ["drive"] }] },
  ] }), { code: "INVALID_COMMAND" });
});

test("the automatic escape heading shifts outward past a public moon", () => {
  const ship = { ...ownShip, radius: 2, cargoCount: 1 }, moon = { id: "moon", x: 200, y: 0, radius: 15 };
  const bodies = [{ id: "site", x: 70, y: 0, radius: 20 }, moon];
  const heading = Commands.bodyClearEscapeHeading(ship, bodies, 0);
  assert.ok(Math.cos(heading) > 0);
  assert.ok(Math.abs(Math.sin(heading) * (moon.x - ship.x)) > moon.radius + ship.radius);
  assert.equal(Commands.bodyClearEscapeHeading(ship, bodies, 0, .5), .5, "a clear preferred heading is retained");
});
