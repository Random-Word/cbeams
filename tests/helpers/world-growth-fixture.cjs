"use strict";
// rulesVersion is explicit (v17 by default) so a rules-default change cannot drift
// the named workload; 18 selects the paired spectral-signature variant.
module.exports = async function fixture(S, B, { rulesVersion = 17 } = {}) {
  const world = S.create(73129, 73, { scenario: "skirmish-v2", budget: 125, rulesVersion });
  if ((world.rulesVersion ?? 17) !== rulesVersion) throw new Error("The world-growth source cannot create rules v" + rulesVersion + ".");
  for (const [side, count] of [["a", 4], ["b", 10]]) {
    const plan = S.observe(world, side).plan, modules = {}, template = plan.ships[0];
    for (const ship of plan.ships) for (const [type, n] of Object.entries(ship.modules))
      modules[type] = (modules[type] || 0) + n;
    plan.ships = Array.from({ length: count }, (_, i) => ({ ...S.clone(template), id: `${side}-${i + 1}`,
      name: `${side}-${i + 1}`, offset: i * 10, modules: {} }));
    for (const [type, n] of Object.entries(modules)) for (let i = 0; i < n; i++) {
      const target = plan.ships[i % count];
      target.modules[type] = (target.modules[type] || 0) + 1;
    }
    S.deploy(world, side, plan);
  }
  for (const ship of world.ships) ship.flight = { mode: "orbit", bodyId: world.relic.bodyId,
    altitude: ship.side === "a" ? 80 : 100, direction: 1, startedAt: 0 };
  await B.enter(world, S, [world.ships.map(ship => ship.id)]);
  return world;
};
