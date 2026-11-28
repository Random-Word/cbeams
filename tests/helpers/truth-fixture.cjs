"use strict";
const S = require("../../system-model.js");
function systems(heading) {
  return {
    navigation: { mode: "coast", heading, power: 1, duration: 10, targetId: null },
    sensor: { mode: "auto", heading, width: Math.PI * 2, active: true, targetId: null },
    shield: { enabled: true, mode: "fixed", heading, width: 1.2, targetId: null, strategy: "steady",
      schedule: { period: 2, duty: .5, phase: 0 }, syncSystem: "laser", syncGroupId: null },
    deceiver: { effect: "none", mode: "fixed", heading, width: 2.5, targetId: null, signalTargetId: "self" },
    laser: { enabled: true, mode: "auto", heading, width: Math.PI * 2, targetId: null, priority: "time-to-impact",
      shieldPriority: "ignore", firePolicy: "standard", schedule: { period: 2, duty: 1, phase: 0 } },
    launch: { confidence: .75, priority: "grouped" },
  };
}
function world({ tactical = false, scenario } = {}) {
  const w = S.create(1573, 73, { budget: 25, rulesVersion: 17, ...(scenario ? { scenario } : {}) });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    const skirmish = scenario === "skirmish-v2", spacing = skirmish ? side === "a" ? 10 : 200 : 7500;
    plan.ships = [
      { id: `${side}-1`, name: "Relic courier", modules: { drive: 5, sensor: 1, capture: 1, shield: 1 }, offset: -spacing },
      { id: `${side}-2`, name: "Escort", modules: { drive: 3, sensor: 1, laser: 1 }, offset: skirmish ? 0 : spacing },
      ...(skirmish ? [{ id: `${side}-3`, name: "Probe 1", modules: { drive: 3, sensor: 1 }, offset: spacing }] : []),
    ].map(ship => ({ ...ship, systems: systems(plan.bearing + Math.PI) }));
    if (tactical) {
      plan.ships = [plan.ships[0]]; plan.speed = 0;
      plan.ships[0].modules = { drive: 1, sensor: 1, laser: 1, capture: 1, shield: 1 };
    }
    S.deploy(w, side, plan);
  }
  if (tactical) {
    w.ships.forEach((s, i) => {
      Object.assign(s, { x: 4000000 + i * 200, y: 100, layer: 2, vx: 0, vy: 0 });
      S.applyCommands(w, s.side, { groups: [{ shipIds: [s.id], flight: { mode: "coast" },
        systems: { sensor: { mode: "fixed", width: Math.PI * 2, active: true },
          laser: { enabled: true }, shield: { enabled: false } } }] }, { assess: false });
    });
    const [shooter, target] = w.ships;
    const contact = { id: "fixture-delivered-track", ownerId: shooter.id, kind: "track", layer: 2,
      x: target.x, y: target.y, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
      positionSigma: .001, velocitySigma: .001, observations: 4 };
    w.intel.a.contacts = [contact];
    require("../../fleet-intelligence.js").receive(w, shooter, { id: "fixture-receipt", kind: "contact", originId: shooter.id,
      sentAt: 0, observedAt: 0, data: contact }, { at: 0 });
    target.y += 50; // Synthetic stale delivered aim, with an ordinary physical miss.
    S.applyCommands(w, "a", { groups: [{ shipIds: [shooter.id], systems: { laser: {
      enabled: true, mode: "track", targetId: contact.id, width: Math.PI * 2 } } }] }, { assess: false });
    S.applyCommands(w, "b", { groups: [{ shipIds: [target.id], systems: { laser: { enabled: false } } }] }, { assess: false });
    S.remember(w);
  }
  return w;
}
module.exports = { world };
