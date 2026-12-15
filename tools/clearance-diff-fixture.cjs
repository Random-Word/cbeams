"use strict";
const { isDeepStrictEqual } = require("node:util");
const { inputFixture } = require("./capture-diff-fixture.cjs");
const { clearance } = require("./capture-diff-allow.json");

function fixture(S, Fleet, seed) {
  const { w, ship, wing, track } = inputFixture(S, "scope-id", 0, Fleet);
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed >>> 16;
  };
  const kind = random() % 8, topology = random() % 4;
  w.relics = [{ kind: "body", bodyId: "site-2" }, { kind: "body", bodyId: "site-1" }];
  w.objectives.total = 2;
  w.objectives.score = { a: 0, b: 0 };
  w.publicStartingSites = w.bodies.map(body => ({ bodyId: body.id }));
  Object.assign(w.rules, { excavationDwell: 4 + random() % 5, captureDwell: 4 });
  const advance = end => {
    while (w.time < end && w.phase !== "complete") {
      const dt = S.stepSize(w, end - w.time);
      S.moveShips(w, dt); S.afterStep(w, dt);
    }
  };
  const install = command => S.applyCommands(w, "a", command, { assess: false });
  const coast = { mode: "coast" };
  const group = (s, flight) => ({ shipIds: [s.id], flight });
  if (topology === 1 || topology === 2) {
    wing.x = ship.x + 100000;
    advance(1);
    Fleet.settleBubbles(w);
    if (Fleet.ensure(ship) !== Fleet.ensure(wing)) throw new Error("Missing topology join.");
    if (topology === 2) {
      wing.x = ship.x + 190000;
      advance(2);
      Fleet.settleBubbles(w);
      if (Fleet.ensure(ship) === Fleet.ensure(wing)) throw new Error("Missing topology split.");
    }
  } else if (topology === 3) {
    wing.x = ship.x;
    install({ groups: [], reconfigure: [{ kind: "dock", shipId: wing.id, targetId: ship.id }] });
    advance(14);
    if (!w.events.some(e => e.type === "groups-merged")) throw new Error("Missing topology dock.");
  }
  const own = w.ships.filter(s => s.side === "a" && s.alive);
  const flight = { mode: "sequence", legs: [{ mode: "capture", bodyId: "site-2", timeout: 30, onFailure: 2 },
    { mode: "escape", heading: 0, duration: 10 }, { mode: "burn", heading: Math.PI, duration: 20, power: 1 }] };
  const hull = own.find(hull => hull.id === ship.id) ?? own[0];
  let standing = coast;
  if (kind === 1) {
    const body = S.bodyPose(w.bodies, "site-2", w.time);
    Object.assign(hull, { x: body.x + 3010 + random() % 1200, vx: -3 });
  } else if (kind === 2) {
    standing = flight;
    install({ groups: [group(hull, flight)] });
    advance(w.time + 1 + random() % 3);
  } else if (kind === 3) {
    for (const s of own) s.layer = 2;
  } else if (kind === 4) {
    Object.assign(hull, { layer: 2, x: 100000, y: 100000, vx: 0, vy: 0 });
    standing = { mode: "sequence", legs: [{ mode: "crash-translate", toLayer: 1, timeout: 10 },
      { mode: "coast", duration: 60 }] };
    install({ groups: [group(hull, standing)] });
    advance(w.time + 1);
    S.activeFlight(hull, hull.flight, w.bodies, w.time);
    if (hull.layer !== 1 || hull.flightProgress.index !== 1) throw Error("Missing completed translation.");
  } else if (kind >= 5) {
    const cargoId = track.id;
    const report = { ...track, kind: "mobile", ownerId: hull.id, x: hull.x, y: hull.y, vx: 0, vy: 0,
      epoch: w.time, deliveredAt: w.time, cargoOrigin: 1001 };
    const survey = Fleet.ensure(hull).survey ||= {};
    survey.mobile = { ...survey.mobile, tracks: [{ id: cargoId, fix: report, lastReceivedAt: w.time }] };
    w.relics[0] = { kind: "drifting", pose: { x: hull.x, y: hull.y, vx: 0, vy: 0 } };
    w.rules.looseCaptureDwell = 4;
    const task = { mode: "capture", cargoId };
    standing = kind === 7 ? { mode: "sequence", legs: [{ ...task, timeout: 30 }, { mode: "coast", duration: 60 }] } : task;
    install({ groups: [group(hull, standing)] });
    S.capture(w, 0);
    w.time += 4;
    S.capture(w, 4);
    if (w.relics[0].kind !== "carried") throw Error("Missing completed pickup.");
    if (kind === 6) {
      hull.inventory.find(m => m.id === w.relics[0].moduleId).hp = 0;
      w.time++;
      S.capture(w, 1);
      if (w.relics[0].kind !== "drifting") throw Error("Missing drop.");
      w.time++;
      survey.mobile = { ...survey.mobile, tracks: [{ id: cargoId, lastReceivedAt: w.time,
        fix: { ...report, ...w.relics[0].pose, epoch: w.time, deliveredAt: w.time } }] };
    } else if (kind === 7) {
      w.time++;
      S.activeFlight(hull, hull.flight, w.bodies, w.time);
      if (hull.flightProgress.index !== 1) throw Error("Missing completed pickup leg.");
    }
  }
  const command = { groups: [] };
  if (random() % 2) command.duration = 60 + random() % 30;
  const edited = new Set();
  for (const s of own.filter(h => h !== hull)) if (random() % 2) {
    command.groups.push(group(s, { mode: "burn", heading: 0, duration: 1, power: .1 }));
    edited.add(s.id);
  }
  if (kind === 0 || kind === 1) {
    command.groups.push(group(hull, kind === 0 ? flight : { mode: "rendezvous", bodyId: "site-1" }));
    edited.add(hull.id);
  }
  const repeated = { ...command, groups: [...command.groups] };
  for (const s of own) if (!edited.has(s.id)) repeated.groups.push(group(s, s === hull ? standing : coast));
  return { w, hull, command, repeated, install, advance, kind, topology, horizon: 10 + random() % 135,
    continuation: kind !== 5 && kind !== 6, repeatedHull: !edited.has(hull.id) };
}
function verdict(S, w, command) {
  try { S.validateCommands(w, "a", command, { combatWarnings: false }); return []; }
  catch (error) {
    if (error.code !== "INVALID_COMMAND" || !error.issues?.length) throw error;
    return [...new Set(error.issues.map(issue => issue.code))].sort();
  }
}
function clearanceInvariant(S, Fleet, Main, MainFleet, seed) {
  const { w, hull, command, repeated, install, advance, kind, topology, horizon, continuation, repeatedHull } = fixture(S, Fleet, seed);
  const preview = (draft, horizon) => S.preview(w, "a", draft, { horizon, mandatorySafety: false });
  const base = preview(command, horizon), unchanged = preview(repeated, horizon);
  const alternate = preview(command, horizon < 60 ? 140 : 10);
  const coverage = report => report.paths.map(({ id, surfaceAssessment }) => [id, surfaceAssessment])
    .sort(([a], [b]) => a.localeCompare(b));
  const before = verdict(S, w, command), repeatedVerdict = verdict(S, w, repeated);
  const prior = fixture(Main, MainFleet, seed), mainVerdict = verdict(Main, prior.w, prior.command),
    mainRepeated = verdict(Main, prior.w, prior.repeated);
  const mainParity = [], allowedParity = [];
  for (const [phase, expected, actual] of [["base", mainVerdict, before], ["repeat", mainRepeated, repeatedVerdict]]) {
    if (isDeepStrictEqual(expected, actual)) continue;
    const rule = clearance.find(row => row.kind === kind && (row.phase === phase || !row.phase) &&
      isDeepStrictEqual(expected, row.main) && isDeepStrictEqual(actual, row.branch));
    if (rule) allowedParity.push(rule.id);
    else mainParity.push({ phase, expected, actual });
  }
  let revisionMatches = true, recoversDrop = true;
  if (repeatedHull && !repeatedVerdict.length) {
    const sample = fixture(S, Fleet, seed), revision = sample.hull.flightRevision;
    sample.install(sample.repeated);
    revisionMatches = (sample.hull.flightRevision === revision) === continuation;
    if (kind === 6) {
      S.capture(sample.w, 0);
      sample.advance(sample.w.time + 8);
      recoversDrop = sample.w.relics[0].kind === "carried";
    }
  }
  install(command);
  const end = w.time + Math.max(command.duration ?? S.commandLimits(w, "a").defaultDuration, 60);
  advance(end);
  const impacts = w.events.filter(e => e.type === "surface-impact" && e.time <= end && e.side === "a");
  const predicted = base.paths.flatMap(path => path.surfaceAssessment?.hazard?.time <= end ?
    [{ shipId: path.id, ...path.surfaceAssessment.hazard }] : []);
  const matches = (a, b) => a.shipId === b.shipId && a.bodyId === b.bodyId && Math.abs(a.time - b.time) < .05;
  const missed = impacts.filter(impact => !predicted.some(hazard => matches(impact, hazard)));
  const extra = predicted.filter(hazard => !impacts.some(impact => matches(impact, hazard)));
  const display = isDeepStrictEqual(coverage(base), coverage(alternate)) &&
    (!continuation || isDeepStrictEqual(coverage(base), coverage(unchanged)));
  return { kind, topology, allowedParity, mainRouteRejection: mainVerdict.length > 0, impacts: impacts.length,
    ...(!display ? { display: { base: coverage(base), unchanged: coverage(unchanged), alternate: coverage(alternate) } } : {}),
    ...(continuation && !isDeepStrictEqual(before, repeatedVerdict) ? { admission: { before, repeatedVerdict } } : {}),
    ...(!revisionMatches || !recoversDrop || kind === 6 && w.relics[0].kind === "carried" ?
      { continuation: { expected: continuation, revisionMatches, recoversDrop, omittedKind: w.relics[0].kind } } : {}),
    ...(missed.length || extra.length ? { execution: { missed, extra } } : {}),
    ...(mainParity.length ? { mainParity } : {}) };
}

module.exports = { clearanceInvariant };
