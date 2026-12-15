"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js");
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} ≠ ${expected}`);
test("v21 interleaves both gateway families on eight shared radial spokes", () => {
  assert.equal(S.RULES.version, 21);
  assert.equal(S.RULES.gatewayLayout, "radial-interleaved-v1");
  assert.deepEqual(S.Space.SCALES, [1, .25, .0625]);
  assert.equal(S.Space.GATEWAYS.length, 48);
  assert.deepEqual([0, 1, 2].map(n => S.Space.gateways(n).length), [24, 48, 24]);
  for (let sector = 0; sector < 8; sector++) for (let ring = 0; ring < 3; ring++) {
    const down = S.Space.GATEWAYS.find(g => g.id === `gate-0-1-${ring}-${sector}`);
    const up = S.Space.GATEWAYS.find(g => g.id === `gate-1-2-${ring}-${sector}`);
    const angle = sector * Math.PI / 4;
    for (const [g, radius] of [[down, [450000, 1500000, 3250000][ring]], [up, [1000000, 2400000, 3450000][ring]]]) {
      close(g.anchor.x, radius * Math.cos(angle)); close(g.anchor.y, radius * Math.sin(angle));
      const a = S.Space.endpoint(g, g.lower), b = S.Space.endpoint(g, g.upper);
      assert.equal(S.Space.destination(g, g.lower), g.upper);
      assert.equal(S.Space.destination(g, g.upper), g.lower);
      assert.equal(S.Space.destination(g, 3), null);
      assert.equal(b.x, a.x / 4); assert.equal(b.y, a.y / 4);
      for (const [from, to] of [[a, b], [b, a]]) {
        const state = { ...from, x: from.x + 123, y: from.y - 456, vx: 517.4, vy: -13.8 };
        const mapped = S.Space.mapPosition(state, to.layer), ratio = S.Space.scale(to.layer) / S.Space.scale(from.layer);
        close(mapped.x - to.x, 123 * ratio); close(mapped.y - to.y, -456 * ratio);
        assert.equal(mapped.vx, state.vx); assert.equal(mapped.vy, state.vy);
        assert.deepEqual(S.Space.mapPosition(mapped, from.layer), state);
      }
    }
    close(Math.atan2(down.anchor.x * up.anchor.y - down.anchor.y * up.anchor.x,
      down.anchor.x * up.anchor.x + down.anchor.y * up.anchor.y), 0);
  }
  const nodes = S.Space.gateways(1);
  let minimum = Infinity;
  for (let i = 0; i < nodes.length; i++) for (const other of nodes.slice(i + 1))
    minimum = Math.min(minimum, Math.hypot(nodes[i].x - other.x, nodes[i].y - other.y));
  assert.ok(minimum > 45000);
  close(minimum, 25 * S.Space.APERTURE);
  assert.ok(nodes.every(g => g.aperture === 2000));
});
test("delivered public gateway endpoints match physics for both sides and do not depend on either seed", () => {
  const expected = S.Space.SCALES.flatMap((_, n) => S.Space.gateways(n));
  for (const seed of [0, 1573, 73129]) for (const relicSeed of [1, 12, 43]) {
    const w = S.create(seed, relicSeed);
    for (const side of ["a", "b"]) assert.deepEqual(S.observe(w, side).gateways, expected);
  }
});
test("every radial gateway physically translates in both directions with scaled aperture offsets and unchanged velocity", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const p = S.observe(w, side).plan; p.ships = p.ships.slice(0, 1); S.deploy(w, side, p);
  }
  for (const node of S.Space.GATEWAYS) for (const layer of [node.lower, node.upper]) {
    const source = S.Space.endpoint(node, layer), toLayer = S.Space.destination(node, layer);
    const target = S.Space.endpoint(node, toLayer), ratio = S.Space.scale(toLayer) / S.Space.scale(layer);
    const ship = S.clone(w.ships[0]);
    Object.assign(ship, { ...source, x: source.x + 1000, y: source.y + 600, vx: -600, vy: 17,
      flight: { ...S.normalizeFlight({ mode: "translate", nodeId: node.id }, layer), startedAt: 0 } });
    const from = { ...ship, x: source.x + 5000 };
    const translation = S.transitionShip(ship, from, 5, w.bodies);
    assert.ok(translation, `${node.id} from L${layer}`);
    assert.equal(ship.layer, toLayer);
    close(ship.x - target.x, 1000 * ratio); close(ship.y - target.y, 600 * ratio);
    assert.equal(ship.vx, -600); assert.equal(ship.vy, 17);
    assert.deepEqual(translation.lostDrives, []);
  }
});
test("v19 allied fixes expose a gateway transition at the query epoch across layers", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships[0], observer = w.ships.find(s => s.side === ship.side && s !== ship);
  const node = S.Space.GATEWAYS.find(g => g.upper === 2), source = S.Space.endpoint(node, 2);
  Object.assign(ship, { ...source, x: source.x + 100, vx: -1, vy: 2,
    flight: { ...S.normalizeFlight({ mode: "translate", nodeId: node.id }, 2), startedAt: 0 } });
  const before = S.observe(w, observer.side).own.find(s => s.id === observer.id).receivedIntel.friendly[ship.id];
  assert.equal(before.layer, 2);
  const translated = S.transitionShip(ship, { ...ship, x: source.x + 5000 }, 5, w.bodies);
  assert.ok(translated); w.time = 5;
  const fix = S.observe(w, observer.side).own.find(s => s.id === observer.id).receivedIntel.friendly[ship.id];
  assert.deepEqual(fix, { id: ship.id, layer: ship.layer, x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy,
    radius: ship.radius, epoch: 5, accelerationBound: 0, ended: false });
  assert.equal(fix.layer, 1);
});
test("the full arrival circle and deployment offsets can reach an outer L2 gate", () => {
  const radius = S.RULES.arrivalRadius * S.Space.scale(2), gates = S.Space.gateways(2).filter(g => g.id.startsWith("gate-1-2-2-"));
  const outer = Math.hypot(gates[0].x, gates[0].y);
  const worst = Math.sqrt(radius ** 2 + outer ** 2 - 2 * radius * outer * Math.cos(Math.PI / 8));
  assert.ok(worst < 90000 && worst < S.RULES.strategicTurn * S.RULES.arrivalSpeed);
  // Include exact Voronoi boundaries as well as dense samples across all public arrival quadrants.
  let measured = 0;
  for (let i = 0; i <= 4096; i++) {
    const angle = i * Math.PI * 2 / 4096, x = radius * Math.cos(angle), y = radius * Math.sin(angle);
    const nearest = Math.min(...gates.map(g => Math.hypot(g.x - x, g.y - y)));
    measured = Math.max(measured, nearest);
    assert.ok(nearest <= worst + 1e-8);
  }
  close(measured, worst);
  for (const seed of [0, 1, 1573, 73129]) for (const edge of [-1, 0, 1]) {
    const w = S.create(seed, 12);
    for (const side of ["a", "b"]) {
      const p = S.observe(w, side).plan, zone = w.deploymentZones[side], angle = zone.centre + edge * zone.halfWidth;
      p.arrivalGroups = [{ id: "entry", entryBearing: angle, heading: angle + Math.PI, speed: 240 }];
      p.ships = p.ships.slice(0, 2).map((ship, i) => ({ ...ship, arrivalGroup: "entry",
        offset: i ? 100000 : -100000, modules: { drive: 1 } }));
      delete p.bearing; delete p.heading; delete p.speed;
      S.deploy(w, side, p);
    }
    for (const ship of w.ships) {
      const nearest = Math.min(...gates.map(g => Math.hypot(g.x - ship.x, g.y - ship.y)));
      assert.ok(nearest < S.RULES.strategicTurn * S.RULES.arrivalSpeed, "actual hulls include legal maximum tangent offsets");
    }
  }
});
