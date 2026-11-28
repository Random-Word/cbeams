"use strict";
const { inputFixture } = require("./capture-diff-fixture.cjs");

const progress = status => ({ index: 0, startedAt: 0, status, transitions: [] });
const failed = ({ ship }) => { ship.flightProgress = progress("failed"); };
const complete = ({ ship }) => { ship.flightProgress = progress("complete"); };
const site = "site-2";
const point = ship => ({ x: ship.x, y: ship.y, vx: 0, vy: 0 });
const execution = terminalReason => ({ ship }) => {
  ship.interceptPlan.execution.terminalReason = terminalReason;
  ship.interceptPlan.execution.endedAt = 12;
};
const finite = leg => ({ mode: "sequence", legs: [{ ...leg, duration: 12 }] });
const translation = mode => ({ S, w, ship }) => {
  ship.layer = 2;
  return { mode, toLayer: 1, ...(mode === "translate" && { nodeId: S.Space.nodes(w).find(g => g.lower === 1).id }) };
};
const lostTranslation = ({ ship }) => { ship.translationFailure = { code: "PROPULSION_LOST", time: 12 }; };
const crossedTranslation = ({ ship }) => { ship.layer = 1; };
const modes = {
  coast: { flight: () => ({ mode: "coast" }), finite: true },
  burn: { flight: () => ({ mode: "burn", heading: 0, power: .5, duration: 12 }), timed: true },
  escape: { flight: () => ({ mode: "escape", heading: 0 }), finite: true },
  evasive: { flight: () => ({ mode: "evasive", duration: 12 }), timed: true },
  sequence: { flight: () => finite({ mode: "coast" }), timed: true, terminal: complete },
  capture: { flight: ({ S, w, ship, track }) => {
    ship.x = track.x;
    w.rules.looseCaptureDwell = 4;
    return { mode: "capture", cargoId: track.id };
  }, terminal: ({ S, w }) => { S.capture(w, 0); w.time = 4; S.capture(w, 4); } },
  "capture-empty": { flight: ({ w }) => {
    w.publicStartingSites = [{ bodyId: site }];
    return { mode: "capture", bodyId: site };
  }, terminal: ({ ship }) => { ship.extraction = { bodyId: site, status: "no-relic-found" }; } },
  "capture-invalidated": { flight: () => ({ mode: "capture", bodyId: site }),
    terminal: ({ ship }) => { ship.captureTarget = { bodyId: site, status: "invalidated" }; } },
  intercept: { flight: () => ({ mode: "intercept", contactId: "lifecycle-track", profile: "least-time", range: 100, horizon: 60 }),
    terminal: execution("entered-weapon-range") },
  strike: { flight: ({ ship }) => {
    ship.inventory.find(m => m.type === "capture").type = "warhead";
    return { mode: "strike", contactId: "lifecycle-track", horizon: 60 };
  }, terminal: execution("horizon-ended") },
  rendezvous: { flight: ({ wing }) => ({ mode: "rendezvous", shipId: wing.id }), terminal: ({ ship, wing }) => {
    ship.friendlyArrival = { shipId: wing.id, startedAt: ship.flight.startedAt, completedAt: 12 };
  } },
  "body-rendezvous": { flight: () => ({ mode: "rendezvous", bodyId: site, altitude: 150, arrivalAngle: 0 }), terminal: complete },
  orbit: { flight: () => ({ mode: "orbit", bodyId: site, altitude: 150, arrivalAngle: 0 }), terminal: complete },
  "orbit-station": { flight: () => ({ mode: "orbit", bodyId: site, altitude: 80, arrivalAngle: 0, hold: "station" }),
    live: complete, terminal: failed },
  station: { flight: () => ({ mode: "station", bodyId: site, offset: { x: 1080, y: 0 } }),
    live: ({ ship }) => { ship.flightProgress = progress("station-keeping"); }, terminal: failed },
  waypoint: { flight: ({ ship }) => ({ mode: "waypoint", point: point(ship) }), terminal: failed },
  formation: { flight: ({ ship }) => ({ mode: "formation", id: "lifecycle", pattern: "line", spacing: 300,
    objective: { point: { ...point(ship), x: ship.x + 300, layer: 0 } }, timeout: 120 }), terminal: complete },
  "formation-station": { flight: ({ ship }) => ({ mode: "formation", id: "lifecycle", pattern: "line", spacing: 300,
    objective: { point: { ...point(ship), layer: 0 } }, timeout: 60, maintainStation: true }),
  live: ({ ship }) => { ship.flightProgress = progress("station-keeping"); }, terminal: failed },
  translate: { flight: translation("translate"), terminal: lostTranslation, crossed: crossedTranslation },
  "crash-translate": { flight: translation("crash-translate"), terminal: lostTranslation, crossed: crossedTranslation },
};

const names = [...Object.keys(modes), "group-burn", "group-formation", "systems-burn", "systems-capture"];
function systemsInvariant(S, Fleet, seed, name) {
  const capture = name === "systems-capture", outcomes = {};
  for (const count of [1, 2]) for (const edit of ["stagger", "sensor", "laser", "module"]) {
    const { w, ship, wing } = inputFixture(S, "scope-id", 0, Fleet, { drive: 2, capture: 2, shield: 2, sensor: 1, laser: 1 });
    const hulls = [ship, wing].slice(0, count);
    if (count === 2) Object.assign(wing, { x: ship.x + 10, y: ship.y });
    const flight = capture ? { mode: "capture", bodyId: site } : { mode: "burn", heading: 0, duration: 90, power: .5 };
    const submit = patch => ({ duration: 60, groups: [{ shipIds: hulls.map(h => h.id), flight, ...patch }] });
    const apply = patch => S.applyCommands(w, "a", submit(patch), { assess: false, combatWarnings: false });
    if (capture) {
      w.publicStartingSites = [{ bodyId: site }];
      w.relics[0] = { kind: "body", bodyId: site };
      w.rules.excavationDwell = 12;
    }
    apply({});
    if (capture) {
      S.capture(w, 0);
      w.sites[site].excavation = 12;
      w.time = 8; S.capture(w, 8);
    } else w.time = 20 + seed % 15;
    const patch = edit === "stagger" ? { systems: { shield: { stagger: true, strategy: "cycle",
      schedule: { period: 6, duty: .5, phase: 0 } } } } :
      edit === "sensor" ? { systems: { sensor: { active: false } } } :
      edit === "laser" ? { systems: { laser: { enabled: false } } } :
      { moduleMissions: Object.fromEntries(hulls.map(h => [h.inventory.find(m => m.type === "laser").id, { enabled: false }])) };
    const clock = h => [h.flight.startedAt, h.flightRevision, h.extraction?.coupling, h.flightOwner?.at];
    const before = hulls.map(clock);
    let validation;
    try { validation = S.validateCommands(w, "a", submit(patch), { assess: false }); }
    catch (error) {
      if (error.code !== "INVALID_COMMAND") throw error;
      outcomes[`${count}-${edit}`] = false;
      continue;
    }
    const forecasts = capture ? S.preview(w, "a", submit(patch), { horizon: 1, mandatorySafety: false }).paths : [];
    apply(patch);
    outcomes[`${count}-${edit}`] = before.every(([at, revision, coupling, ownedAt], i) => {
      const hull = hulls[i], after = clock(hull);
      const work = forecasts.find(path => path.id === hull.id)?.phases.operation;
      const applied = edit === "stagger" ? hull.inventory.filter(m => m.type === "shield").map(m => m.mission?.schedule?.phase).join() === "0,3" :
        edit === "sensor" ? hull.systems.sensor.active === false :
        edit === "laser" ? hull.systems.laser.enabled === false : hull.inventory.find(m => m.type === "laser").mission?.enabled === false;
      return applied && after[0] === at && after[1] === revision && after[3] === ownedAt && (!capture ||
        coupling === 8 && after[2] === coupling && work?.remainingWorkSeconds === S.rulesFor(w).captureDwell - coupling &&
        !work.couplingRestart && !validation.warnings?.some(row => row.code === "CAPTURE_PROGRESS_RESET"));
    });
  }
  return { name, outcomes };
}
function groupInvariant(S, Fleet, seed, name) {
  const formation = name === "group-formation", outcomes = {};
  const cases = ["live", "terminal-member", "add", "remove", "reorder"];
  if (formation) cases.push("new-lead", "explicit-equivalent-lead", "split-command-groups");
  for (const state of cases) {
    const { w, ship, wing } = inputFixture(S, "scope-id", 0, Fleet);
    Object.assign(wing, { x: ship.x + 450, y: ship.y + 100 });
    const pair = seed % 2 ? [ship.id, wing.id] : [wing.id, ship.id];
    const f = formation ? modes.formation.flight({ ship }) : { mode: "burn", heading: 0, power: .5, duration: 90 };
    const order = (ids, flight = f) => ({ groups: [{ shipIds: ids, flight }] });
    const apply = patch => S.applyCommands(w, "a", patch, { assess: false, combatWarnings: false });
    apply(order(state === "add" ? pair.slice(0, 1) : pair));
    w.time = 16 + seed % 49;
    if (state === "terminal-member") failed({ ship: seed % 2 ? ship : wing });
    const ids = state === "reorder" ? pair.slice().reverse() : state === "remove" ? pair.slice(0, 1) : pair;
    const next = state === "new-lead" ? { ...f, leadId: pair[1] } :
      state === "explicit-equivalent-lead" ? { ...f, leadId: pair[0] } : f;
    const command = state === "split-command-groups" ?
      { groups: ids.map(id => ({ shipIds: [id], flight: next })) } : order(ids, next);
    const continued = ["live", "explicit-equivalent-lead", "split-command-groups"].includes(state);
    const before = new Map([ship, wing].map(hull => [hull.id, [hull.flightRevision ?? 0, hull.flight.startedAt]]));
    apply(command);
    const lead = next.leadId ?? ids[0], members = [lead, ...ids.filter(id => id !== lead)];
    outcomes[state] = [ship, wing].every(hull => {
      const selected = ids.includes(hull.id), changed = selected && !continued;
      const [revision, startedAt] = before.get(hull.id);
      return (hull.flightRevision ?? 0) === revision + Number(changed) &&
        hull.flight.startedAt === (changed ? w.time : startedAt) &&
        (!formation || !selected || hull.flight._formation.leadId === lead &&
          hull.flight._formation.members.join() === members.join());
    });
  }
  return { name, outcomes };
}
function fixture(S, Fleet, seed, name, state) {
  const { w, ship, wing, track } = inputFixture(S, "scope-id", 0, Fleet);
  const now = 16 + seed % 49, spec = modes[name], args = { S, w, ship, wing, track };
  const flight = spec.flight(args);
  const contact = { id: "lifecycle-track", kind: "track", ownerId: ship.id, layer: ship.layer,
    x: ship.x + 750, y: ship.y, vx: 0, vy: 0, epoch: 0, deliveredAt: 0,
    observations: 3, positionSigma: 1, velocitySigma: .01 };
  w.intel.a.contacts.push(contact);
  Fleet.setContact(Fleet.ensure(ship), contact.id, contact);
  const command = { groups: [{ shipIds: [ship.id], flight: spec.finite && state === "terminal" ? finite(flight) : flight }] };
  const apply = patch => S.applyCommands(w, "a", patch, { assess: false, combatWarnings: false });
  apply(command);
  (state === "terminal" ? spec.terminal : state === "crossed" ? spec.crossed : spec.live)?.(args);
  w.time = state === "live" && spec.timed ? 1 + seed % 10 : now;
  if (state === "terminal" && spec.finite) S.activeFlight(ship, ship.flight, w.bodies, w.time);
  return { ship, w, command, apply };
}
function lifecycleInvariant(S, Fleet, seed, name = names[(seed - 1) % names.length]) {
  if (name.startsWith("group-")) return groupInvariant(S, Fleet, seed, name);
  if (name.startsWith("systems-")) return systemsInvariant(S, Fleet, seed, name);
  const outcomes = {};
  for (const state of ["live", "terminal", ...(modes[name].crossed ? ["crossed"] : [])]) {
    const { ship, w, command, apply } = fixture(S, Fleet, seed, name, state);
    const revision = ship.flightRevision, startedAt = ship.flight.startedAt;
    const baseline = fixture(S, Fleet, seed, name, state);
    baseline.apply({ groups: [] });
    const omitted = baseline.ship.flightRevision === revision && baseline.ship.flight.startedAt === startedAt;
    try { apply(command); }
    catch (error) {
      if (state !== "crossed" || !error.issues?.some(issue => issue.code === "NONADJACENT_TRANSLATION")) throw error;
      outcomes[state] = omitted && ship.flightRevision === revision;
      continue;
    }
    outcomes[state] = omitted && (state === "live" ? ship.flightRevision === revision && ship.flight.startedAt === startedAt :
      state === "terminal" && ship.flightRevision === revision + 1 && ship.flight.startedAt === w.time);
  }
  return { name, outcomes };
}
module.exports = { names, lifecycleInvariant };
