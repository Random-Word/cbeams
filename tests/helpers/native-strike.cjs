"use strict";
const Combat = require("../../combat-model.js");

module.exports = function nativeStrike(config) {
  const { FAIR_MODULE_PHYSICS: profiles, MODULE_CATALOG: catalog } = Combat;
  const spent = { friendly: 0, enemy: 0 };
  const bodies = config.bodies.map(body => {
    const modules = body.modules.map(module => {
      const { mass, hp } = profiles[module.type];
      return { ...module, mass, hp, maxHp: hp };
    });
    spent[body.team] += catalog.hull.points + modules.reduce((n, module) => n + catalog[module.type].points, 0);
    return { ...body, modules, hullMass: profiles.hull.mass, radius: profiles.hull.radius, signature: profiles.hull.signature,
      controller: { type: "coast", cadence: config.dt, parameters: {} } };
  });
  const ledger = spentPoints => ({ budgetPoints: spentPoints, spentPoints, unspentPoints: 0 });
  const resourceLedger = { defender: ledger(spent.friendly), attacker: ledger(spent.enemy) };
  return Combat.runScenario({ ...config, fairMode: true, bodies, resourceLedger }, {
    guidanceController: ({ own }) => ({ fx: 0, fy: 0, ...(own.warhead && {
      arming: { shipId: own.id, mode: "immediate", startedAt: -0.5, armedAt: 0 },
    }) }),
  });
};
