"use strict";
function instrumentProjection(source) {
  if (source.includes("createSystemCore({")) {
    return source.replace("createSystemCore({", "createSystemCore({ exposeReplayRead: true, ");
  }
  const names = ["contactsFor", "observedFix", "observedChannel", "terminalOutcome", "mobileActive"];
  if (!names.every(name => source.includes(`function ${name}(`))) return source;
  const merge = "const contacts = [...tactical, ...w.intel[side].contacts.filter(c => !tactical.some(t => t.id === c.id))];";
  const receiverMerge = "const byId = new Map();\n  for (const c of [...tactical, ...w.intel[side].contacts])";
  const deliveredMerge = "for (const c of [...tactical, ...w.intel[side].contacts, ...received])";
  const evidence = "q.weaponEvidence = weaponEvidence(q, w.ships.find(s => s.id === q.ownerId && s.side === side));";
  if ((!source.includes(merge) && !source.includes(receiverMerge) && !source.includes(deliveredMerge)) || !source.includes(evidence)) return source;
  // Only observer facades take this branch. Physics, previews, live observation
  // and the canonical world execute the untouched source-pinned implementation.
  return source.replace(merge, `const replayIds = w.__replayRender ? new Set(tactical.map(c => c.id)) : null;
  const contacts = [...tactical, ...w.intel[side].contacts.filter(c =>
    replayIds ? !replayIds.has(c.id) : !tactical.some(t => t.id === c.id))];`)
    .replace(evidence, `if (!w.__replayRender) ${evidence}`) +
    `\nmodule.exports.__replayRead = { ${names.join(", ")}${source.includes("function groups(") ? ", groups, Combat" : ""}${source.includes("function observedContactsFor(") ? ", observedContactsFor" : ""} };\n`;
}

function privateProjection(game, w, side, ships, tacticalFrame) {
  const read = game.__replayRead;
  // Single-relic archives retain their legacy alias handling in game.observe.
  if (!read || !w.relics || !["publicRelicSites", "timeLimitFor", "carriedRelics"].every(name => typeof game[name] === "function"))
    return null;
  const facade = { ...w, __replayRender: true, ...(tacticalFrame ? { tacticalFrame } : {}) };
  const intel = w.intel[side];
  const channel = (key, kind, anchored) => intel[key] || {
    bearings: intel.bearings.filter(r => r.anchored === anchored),
    fix: intel.fix?.kind === kind ? intel.fix : null,
    identification: intel.fix?.kind === kind ? intel.identification : null,
  };
  const sites = game.publicRelicSites(w);
  const timeLimit = game.timeLimitFor(w);
  const outcome = read.terminalOutcome(w);
  return { own: ships.filter(s => s.side === side), contacts: (read.observedContactsFor || read.contactsFor)(facade, side),
    ...(sites.length ? { publicRelicSites: sites,
      ...(timeLimit === null ? {} : { clock: { simulatedTimeLimit: timeLimit, remaining: Math.max(0, timeLimit - w.time) } }) } : {}),
    outcome: outcome && { ...outcome, score: w.objectives?.score || {} },
    relic: { fix: read.observedFix(intel.fix, w.time),
      anchored: { ...read.observedChannel(channel("anchored", "body", true), w.time, w),
        fixes: (intel.anchored?.fixes || []).map(f => read.observedFix(f, w.time)) },
      mobile: { ...read.observedChannel(channel("mobile", "mobile", false), w.time, w),
        tracks: (intel.mobile?.tracks || []).map(t => ({ id: t.id, ...read.observedChannel(t, w.time, w),
          settlement: t.settlement || null })) },
      ownCargo: ships.filter(s => s.side === side).flatMap(s => game.carriedRelics(w, s).map(r => ({
        kind: "own-carrier", shipId: s.id, moduleId: r.moduleId, layer: s.layer,
        x: s.x, y: s.y, vx: s.vx, vy: s.vy, epoch: w.time, positionSigma: 0 }))),
      signalState: read.mobileActive(intel) ? "mobile" : intel.bearings.length ? "anchored" : "unknown" } };
}
module.exports = { instrumentProjection, privateProjection };
