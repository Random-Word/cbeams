"use strict";
// Strike-draft inspection, designation, and preview summarization helpers for system-acp-player.
const Play = require("./play-state.js");
const Commands = require("./play-commands.js");
const { evidenceEpoch } = require("./contact-targeting.js");
const Typed = require("./closed-tool-schema.cjs");
const fail = (code, message) => Object.assign(new Error(message), { code });
const correctable = (code, message) => Object.assign(fail(code, message), { correctable: true });

function commanderDesignations(view, command) {
  const designations = Play.resolveReceiverDesignations(view, command);
  const mismatches = designations.unresolved.filter(row => row.code === "CONTACT_RECEIVER_MISMATCH");
  if (mismatches.length) throw Object.assign(correctable("INVALID_COMMAND", "An exact contact address names a different receiver than its order recipient."),
    { issues: mismatches, recovery: "Correct each listed recipient and field, then resubmit the edit and preview/validate. No orders or draft changes were applied." });
  const ambiguous = designations.unresolved.filter(row => row.code.includes("AMBIGUOUS"));
  if (ambiguous.length) throw Object.assign(correctable("INVALID_COMMAND", "Contact address is ambiguous in this receiver's delivered evidence."),
    { issues: ambiguous, recovery: "Retry this hull alone with one issues[].acceptedForms targetId (receiver:[shipId,localId]) at the same path, then preview/validate. Contact facet:lookup lists the same addresses." });
  return designations;
}
function checkStagedTaskGroups(own, command, steps) {
  const replacements = new Map(), taskTypes = ["sensor", "deceiver"];
  for (const { shipId, patch } of steps) for (const type of taskTypes) {
    if (!Array.isArray(patch?.systems?.[type]?.groups)) continue;
    if (!replacements.has(shipId)) replacements.set(shipId, new Set());
    replacements.get(shipId).add(type);
  }
  if (!replacements.size) return;
  const topology = command.reconfigure || [];
  if (topology.length) {
    const known = new Set(own.filter(s => Array.isArray(s.inventory)).map(s => s.id));
    for (const op of topology) {
      if (!known.has(op.shipId)) return;
      if (op.kind === "dock") {
        if (!known.has(op.targetId)) return;
      } else if (op.kind === "separate") {
        // Automatic IDs depend on retired hulls the commander cannot see.
        if (op.childId === undefined || known.has(op.childId)) return;
        known.add(op.childId);
      }
    }
  }
  const hulls = topology.length ? Commands.projectTopology(own, { reconfigure: topology }) : own;
  const { taskGroupAssignmentIssue } = require("./combat-model.js");
  const issues = [];
  for (const group of command.groups || []) for (const shipId of group.shipIds) {
    const types = replacements.get(shipId);
    if (!types) continue;
    const hull = hulls.find(s => s.id === shipId);
    if (!hull?.alive || !Array.isArray(hull.inventory)) continue;
    for (const type of types) {
      const groups = group.systems?.[type]?.groups;
      // An empty deceiver list may normalize away under the effective effect:'none'.
      if (!groups || (type === "deceiver" && !groups.length)) continue;
      const issue = taskGroupAssignmentIssue(hull.inventory, type, groups);
      if (!issue) continue;
      if (issue.requiredAssignments) delete issue.actual;
      issues.push({ ...issue, shipId, path: `systems.${issue.path}` });
    }
  }
  if (!issues.length) return;
  const first = issues[0];
  throw Object.assign(correctable("INVALID_COMMAND", `${first.shipId}: ${first.message} No draft changes were applied.`),
    { issues, recovery: issues.length === 1 ? first.recovery : "Correct each listed hull's task-group assignment and stage again." });
}
const object = value => value && typeof value === "object" && !Array.isArray(value);
const utf8 = value => Buffer.byteLength(JSON.stringify(value));
const missileStrikeTopic = "missile-strike";
const strikeSupportTopic = "strike-support";
const missileDesignationFacet = "missile-designation";
const strikeExampleLead = 120, strikeExampleTolerance = 10;
const strikeExampleReachSeconds = 1200, strikeExampleMaxDistanceKm = 250000;
function checkedCall(tools, tool, args) {
  Typed.validate(args, tools[tool].inputSchema, { tool });
  return { tool, arguments: args };
}
function draftRouteBlocker(issue, draft) {
  if (!issue?.shipId || !/^groups\[\d+\]\.flight(?:\.|\[|$)/.test(issue.path || "")) return;
  const result = { code: issue.code, shipId: issue.shipId, legIndex: issue.legIndex ?? null, path: issue.path,
    at: issue.at ?? issue.predictedTime ?? issue.forecastEndEpochSeconds ?? issue.time ?? null,
    ...(issue.bodyId ? { bodyId: issue.bodyId } : {}),
    ...(typeof issue.condition === "string" ? { condition: issue.condition.slice(0, 160) } : {}) };
  const command = draft.input.command;
  const flight = command.groups?.find(g => g.shipIds.includes(issue.shipId))?.flight;
  const leg = flight?.legs?.[issue.legIndex];
  if (issue.code === "PREDICTED_GOAL_TIMEOUT" && leg?.mode === "strike" && !command.patternStrike) {
    const later = Number.isInteger(leg.onFailure) && leg.onFailure > issue.legIndex && leg.onFailure < flight.legs.length;
    result.edit = { action: "sequence", field: `legs[${issue.legIndex}]`,
      ...(later ? { authoredFallback: leg.onFailure } : { fallback: "no-reachable-authored-fallback",
        fallbackField: `legs[${issue.legIndex}].onFailure` }),
      read: { tool: "read_draft", arguments: { draftId: draft.id, revision: draft.revision ?? 1, shipId: issue.shipId, facet: "input" } },
      recovery: "Stage a revised sequence for this hull with orders stage:true and the reviewed draftHash. " +
        (later ? "Inspect why the linked leg was not reached." : "If authoring an exit, link onFailure to its later zero-based index.") +
        " No clear exit is established. Preview through timeout and the exit, then validate." };
  }
  return result;
}
const defaultRolloutDuration = observation => Commands.forObservation(observation).command.properties.duration.default;
const openStrikeDraft = (tools, snapshotId, observation) => checkedCall(tools, "orders", { snapshotId, stage: true,
  changes: [{ actions: [{ action: "rollout", duration: defaultRolloutDuration(observation) }] }] });
const unstageStrikeCall = draft => ({ tool: "stage_pattern",
  arguments: { draftId: draft.id, snapshotId: draft.snapshotId, action: "unstage", hash: draft.hash } });
const strikeBriefCall = (draft, hulls, briefing) => ({ tool: "orders",
  arguments: { draftId: draft.id, snapshotId: draft.snapshotId, stage: true,
    changes: [{ hulls, actions: [{ action: "captain", program: { briefing } }] }] } });
const strikeHulls = ids => ({ count: ids.length, shipIds: ids.slice(0, 3) });
function missileStrikeRules(tools, snapshotId, observation, pendingDraft) {
  if (observation.phase === "deployment") return { topic: missileStrikeTopic, guide: "/spec.html#v21-strike-plan",
    text: "Minimum missile fit: drive + warhead. An optional onboard deceiver can conceal emitted bands, not active echoes. " +
      "Sensor support can come from another hull in the same delivered contact picture, or fit an onboard sensor and opt into active-at-arrival in planning. Optional jammer support uses a deceiver in jam mode to raise sensor noise, not to cloak. " +
      "Timed previews open in planning: each slot needs an own live powered layer-0 warhead hull and a fresh ranged designation from an own receiver. A pass is not a hit." };
  const call = (tool, args) => checkedCall(tools, tool, args);
  const at = { snapshotId }, live = pendingDraft?.snapshotId === snapshotId ? pendingDraft : null;
  const binding = live ? { ...at, draftId: live.id } : at;
  const draft = { ...at, draftId: live?.id ?? "RETURNED_DRAFT_ID" };
  const brief = strikeBriefCall({ id: draft.draftId, snapshotId }, ["OWN_HULL_ID"], "YOUR_CAPTAIN_BRIEF");
  return { topic: missileStrikeTopic, guide: "/spec.html#v21-strike-plan",
    text: "Timed: powered layer-0 warheads, fresh layer-0 track (picture → members → addresses; receiverId = sourceHullId). Direct strike: preview_draft with draftId, snapshotId, shipId and horizon; read routes[].terminal.",
    recipe: {
      findTrack: call("inspect", { ...at, kind: "contact", facet: "picture" }),
      noRange: "A bearing cannot qualify. Read designation first for installed cues and this hull's range; use contact/acquisition for sensor options. An active cue emits and may miss. Recheck delivered range before committing.",
      designation: missileDesignationCall(tools, snapshotId, "OWN_MISSILE_ID"),
      preview: call("preview_pattern", { ...binding, kind: missileStrikeTopic, shipIds: ["OWN_MISSILE_ID"],
        target: { kind: "delivered-track", sourceHullId: "OWN_RECEIVER_ID", contactId: "LOCAL_CONTACT_ID" },
        arriveAt: observation.time + strikeExampleLead, toleranceSeconds: strikeExampleTolerance, continueUnassigned: true }),
      amend: "Optional overrides: [{shipId, axisRad?, arrivalOffsetSeconds?, fallbackLegs?, terminalSensor?:'active-at-arrival'}]. Fallback: one or two timed rated burn/coast legs, ≤300 s.",
      terminalSensor: "Live onboard sensor only. First eligible SYSTEM exchange at/after sensorDueAt (selected gate + hull offset, not terminal entry or arming). Auto may cue another local contact or search wide; emits until retask/role handling. No future returns forecast.",
      review: "Read decisionReview and awaitingOrders. Stageable is route only; held evidence and timeout are conditional. Use exact retry calls and re-preview after sensor edits.",
      stage: call("stage_pattern", { ...binding, kind: "strike", proposalId: "0123456789abcdef01234567" }),
      commit: "Review, then stage. Staging without a draft creates one. Unrelated hull edits preserve the strike; participant edits remove it. Validate the current draft, then seal explicitly.",
      coverage: "Address every hull before seal. Use continueUnassigned in the preview or continueRest at seal to explicitly continue untouched hulls. First seal can add briefAll and reserve holds.",
      ...(!live ? { openDraft: openStrikeDraft(tools, snapshotId, observation) } : {}),
      brief: call(brief.tool, brief.arguments),
      coverOthers: call("orders", { ...draft, stage: true,
        changes: [{ hulls: ["UNADDRESSED_OWN_HULL_ID"], actions: [{ action: "continue" }] }] }),
    } };
}
function quickStrikeOccupied(source, command) {
  const occupied = Play.patternOccupiedHulls(source, command);
  for (const row of command?.groups || []) if (row.flight || row.moduleMissions || row.resetModuleMissions ||
      ["surfaceAvoidance", "sensor", "deceiver", "laser"].some(kind => Object.hasOwn(row.systems || {}, kind)))
    for (const id of row.shipIds) occupied.add(id);
  return occupied;
}
const { shipIds: strikeHullsSchema, target: strikeTargetSchema } = Commands.missileStrikeRequest.properties;
const fitsId = (id, schema) => typeof id === "string" && id.length >= schema.minLength && id.length <= schema.maxLength;
const picture = ship => ship.contactPictureOwnerId ?? ship.receivedIntel?.contactsSource?.ownerId ?? ship.id;
const liveMissile = ship => ship.alive && ship.inventory?.some(m => m.type === "warhead" && m.hp > 0);
const poweredMissile = ship => ship.layer === 0 && ship.acceleration > 0 && fitsId(ship.id, strikeHullsSchema.items);
const exactStrikeContact = (ship, id) => ship.receivedIntel?.contacts?.[id]?.id === id &&
  !Object.hasOwn(ship.receivedIntel.contactAliases || {}, id);
const wideStrikeTrack = (sigma, rules) => sigma === null || sigma > (rules.blastRadius ?? 12);
function strikeCueBlocker(track, rules) {
  if (track.suspect === true || track.crossFix?.suspect === true) return "suspect-contact-reacquire-first";
  if (track.positionSigma > 10 * (rules.blastRadius ?? 12)) return "wide-uncertainty-acquire-first";
}
const strikeCueRecovery = status => status === "suspect-contact-reacquire-first" ?
  "Launching on this suspect track relies on an escort or another sensor in the bubble refining the fix before terminal arming. Staging a point approach first is another option." :
  "Uncertainty exceeds ten blast radii. Launching on this track relies on an escort or another sensor in the bubble refining the fix before terminal arming. Another option is to stage a point approach first.";
function missileDesignationCall(tools, snapshotId, id) {
  return checkedCall(tools, "inspect", { snapshotId, kind: "ship", facet: missileDesignationFacet, id });
}
function strikeTiming(time, hulls, track, rules, timeLimit) {
  const note = "Override arriveAt as needed. This gate-time example is not a route, earliest/latest start, or hit or survival forecast.";
  const generic = { lead: strikeExampleLead, timing: { basis: "generic-plus-120s", fromAt: time, note } };
  const { qualifiedPlanTrack, missileWingExampleLead } = require("./pattern-strike.js");
  if (hulls.length > 1) {
    const lead = missileWingExampleLead(hulls, track, time, strikeExampleLead, strikeExampleTolerance, timeLimit);
    return lead === undefined ? generic : { lead, timing: { basis: "held-track-rated-boost-coast", fromAt: time,
      note: "Uses held track motion and rated boost/coast toward the default gates; ignores gravity and terrain. " +
        "Override arriveAt as needed. This is not a route, feasibility or clearance check, earliest/latest start, or hit or survival forecast." } };
  }
  const contactId = track.id;
  const [ship] = hulls, local = ship.receivedIntel?.contacts?.[contactId];
  if (!exactStrikeContact(ship, contactId) || !qualifiedPlanTrack(local, time)) return generic;
  const { x, y } = strikeTrackPosition(local, time), dx = x - ship.x, dy = y - ship.y;
  const vx = local.vx - ship.vx, vy = local.vy - ship.vy;
  const speedSq = vx * vx + vy * vy, closing = -(dx * vx + dy * vy);
  if (!(speedSq > 1e-6 && closing > 0)) return generic;
  const seconds = closing / speedSq;
  // Leave room before the pass for the example tolerance, and shift only for a substantially earlier pass.
  if (!(seconds > 2 * strikeExampleTolerance && seconds <= 90)) return generic;
  const miss = Math.hypot(dx + vx * seconds, dy + vy * seconds);
  if (!(miss <= (rules.engagementRange ?? 2000))) return generic;
  return { lead: Math.floor(seconds / 2), timing: { basis: "delivered-track-own-motion-cv", fromAt: time,
    nominalClosestAt: Number((time + seconds).toFixed(1)), nominalMissKm: Number(miss.toFixed(1)),
    note: "Both velocities held constant. " + note } };
}
function strikePreviewHint(tools, binding, time, hulls, sourceHullId, track, rules, timeLimit) {
  const { lead, timing } = strikeTiming(time, hulls, track, rules, timeLimit);
  return { timing, preview: checkedCall(tools, "preview_pattern", { ...binding, kind: missileStrikeTopic,
    shipIds: hulls.map(ship => ship.id), target: { kind: "delivered-track", sourceHullId, contactId: track.id },
    arriveAt: time + lead, toleranceSeconds: strikeExampleTolerance, continueUnassigned: true }) };
}
function strikePreviewSource({ receiver, track, sigma }, sources, time, rules, qualifiedPlanTrack) {
  const measurement = track.measurement;
  const producer = sources.get(measurement?.originReceiverId);
  if (!producer || producer === receiver || picture(producer) !== picture(receiver) ||
      !fitsId(producer.id, strikeTargetSchema.properties.sourceHullId) ||
      !Number.isSafeInteger(measurement.observationId) || measurement.observationId !== track.observationId ||
      measurement.epoch !== evidenceEpoch(track) ||
      !exactStrikeContact(producer, track.id)) return receiver.id;
  const equivalent = ship => {
    const copy = ship.receivedIntel.contacts[track.id];
    return copy === track || qualifiedPlanTrack(copy, time) && !strikeCueBlocker(copy, rules) &&
      copy.measurement?.originReceiverId === producer.id && copy.observationId === measurement.observationId &&
      copy.measurement.observationId === measurement.observationId &&
      copy.measurement.epoch === measurement.epoch && evidenceEpoch(copy) === measurement.epoch &&
      copy.origin?.observerId === track.origin?.observerId && copy.origin?.trackId === track.origin?.trackId &&
      (copy.stateEpoch ?? copy.epoch) === (track.stateEpoch ?? track.epoch) &&
      copy.x === track.x && copy.y === track.y && copy.vx === track.vx && copy.vy === track.vy &&
      Commands.strikePositionSigma(copy, time, rules.sensing?.assumedAcceleration) === sigma;
  };
  return equivalent(receiver) && equivalent(producer) ? producer.id : receiver.id;
}
function strikeRangeEvidence(contact, time, measuredAt = contact ? evidenceEpoch(contact) : null) {
  return { rangeKind: contact?.kind === "track" ? "ranged-track" : contact?.kind === "bearing" ? "bearing-only" : null,
    evidenceAgeSeconds: Number.isFinite(measuredAt) ? time - measuredAt : null };
}
function designationEvidence(contact, time, sigma) {
  const measuredAt = contact?.measurementEpoch ?? contact?.measurement?.epoch ?? contact?.provenance?.observedAt;
  const originalMeasurementAt = Number.isFinite(measuredAt) ? measuredAt : null;
  return { ...strikeRangeEvidence(contact, time, originalMeasurementAt), originalMeasurementAt,
    ...(Number.isFinite(contact?.deliveredAt) ? { deliveredAt: contact.deliveredAt } : {}),
    ...(contact?.kind === "track" ? { positionSigmaKm: sigma } : {}) };
}
function missileSensorCues(view, ship, qualifiedPlanTrack) {
  const { time, rules } = view, sensors = ship.effectiveSensors || [];
  const contacts = ship.receivedIntel?.contacts, rows = [];
  let localView, omitted = 0;
  for (const module of ship.inventory) {
    if (module.type !== "sensor" || !(module.hp > 0) || module.payloadId) continue;
    const sensor = sensors.find(group => group.moduleIds?.includes(module.id));
    const targetId = sensor?.targetId;
    if (sensor?.mode !== "track" || !targetId ||
        view.bodies.some(b => b.id === targetId) || view.own.some(s => s.id === targetId)) continue;
    if (rows.length >= 2) { omitted++; continue; }
    const appliedAt = Math.max(Commands.moduleOwner(ship, module, "mode").at ?? -Infinity,
      Commands.moduleOwner(ship, module, "targetId").at ?? -Infinity);
    // Start with the exact stored hypothesis. The fleet index can collapse distinct local rows by origin.
    const resolution = exactStrikeContact(ship, targetId) ? { contact: contacts[targetId] } :
      Play.resolveReceiverContact(localView ??= { ...view, contacts: Object.values(contacts || {}) },
        targetId, ship.id, { localOnly: true });
    const contact = resolution.contact;
    const bound = contact && exactStrikeContact(ship, contact.id) && (contact.layer ?? 0) === ship.layer &&
      !contact.mergedInto && !contact.supersededBy && !(contact.deliveredAt > time) && !(contact.receivedAt > time) &&
      !(evidenceEpoch(contact) > time) && !((contact.stateEpoch ?? contact.epoch) > time);
    const sigma = bound && contact.kind === "track" ?
      Commands.strikePositionSigma(contact, time, rules.sensing?.assumedAcceleration) : null;
    const status = !bound ? resolution.via === "ambiguous-delivered-alias" ? "ambiguous-address" : "unbound" :
      contact.kind === "track" ? strikeCueBlocker(contact, rules) ??
        (!qualifiedPlanTrack(contact, time) ? "stale-or-unusable-range" :
          wideStrikeTrack(sigma, rules) ? "wide-or-unknown-uncertainty" : "fresh-ranged") :
        contact.kind === "bearing" ? "bearing-only" : "no-range";
    rows.push({ moduleId: module.id, targetId, appliedAt: Number.isFinite(appliedAt) ? appliedAt : null,
      status: sensor.schedule?.duty === 0 ? "off" : sensor.active === true ? "active" : "passive-only",
      localEvidence: { status, ...(bound ? { contactId: contact.id, address: `receiver:${JSON.stringify([ship.id, contact.id])}`,
        ...designationEvidence(contact, time, sigma) } : {}) } });
  }
  return { sensorCues: rows, ...(omitted ? { omittedSensorCues: omitted } : {}),
    ...(rows.length ? { sensorCueNote: "Same-hypothesis evidence is not a cue receipt. The delivered record cannot confirm which installed cue, if any, produced the return." } : {}) };
}
function quickStrikePropulsionRecovery(tools, binding, selection, own, error) {
  const { shipId } = error.issues[0];
  const { shipIds: selected, overrides, proposalId: _previousProposal, ...request } = selection;
  if (!selected.includes(shipId)) return;
  const ships = selected.map(id => own.find(ship => ship.id === id));
  if (ships.some(ship => !ship)) return;
  const shipIds = ships.filter(ship => ship.id !== shipId && liveMissile(ship) && poweredMissile(ship)).map(ship => ship.id);
  if (shipIds.length) {
    const retained = overrides?.filter(row => shipIds.includes(row.shipId));
    error.correctiveCall = checkedCall(tools, "preview_pattern", { ...binding, ...request, shipIds,
      ...(retained?.length ? { overrides: retained } : {}) });
    error.recovery = "The selected wing was rejected before route solving. If a smaller wing fits your intent, use correctiveCall " +
      "for an independent preview of the still-powered hulls. Gate geometry and routes may change. No orders changed.";
  } else {
    error.correctiveCall = checkedCall(tools, "inspect", { snapshotId: binding.snapshotId, kind: "ship", id: shipId, facet: "resources" });
    error.recovery = "No selected missile hull is still powered. Use correctiveCall to inspect the rejected hull's resources. No orders changed.";
  }
}
function strikeTrackPosition(track, time) {
  const dt = time - (track.stateEpoch ?? track.epoch);
  return { x: track.x + track.vx * dt, y: track.y + track.vy * dt };
}
function missileAcquisitionCue(tools, view, helpers, snapshotId, draft, occupied) {
  const { source } = view, command = draft?.input.command;
  const protectedHulls = new Set([...occupied, ...(command?.continue || []), ...Commands.holdIds(command)]);
  for (const row of command?.groups || []) for (const id of row.shipIds) protectedHulls.add(id);
  const editable = !source.submitted && !source.resolving && !command?.patternStrike && !command?.patternDetach;
  const bearing = Play.bearingAcquisition(view, helpers, ship => editable && ship.editable !== false &&
    fitsId(ship.id, strikeHullsSchema.items) && !protectedHulls.has(ship.id));
  if (!bearing) return;
  return {
    inspect: checkedCall(tools, "inspect", { snapshotId, kind: "contact", facet: "acquisition",
      shipId: bearing.shipId, id: bearing.contactId }),
    ...(bearing.settings && tools.orders ? { ...(bearing.moduleId ? { moduleId: bearing.moduleId } : {}),
      stage: checkedCall(tools, "orders", { snapshotId, stage: true,
        ...(draft ? { draftId: draft.id } : {}), draftHash: draft?.hash ?? null,
        changes: [{ hulls: [bearing.shipId], actions: [{ action: "sensor", settings: bearing.settings }] }] }) } : {}),
    review: bearing.settings ?
      "Optional sensor cue, not a strike target. Active sensing narrows the search, emits and may miss. Validate and seal the sensor draft explicitly, then recheck delivered range on each missile before committing it." :
      "Bearing only. Inspect this receiver's options; active sensing emits and may miss. Recheck delivered range before committing missiles.",
  };
}
function directMissileDraft(tools, view, snapshotId, draft, { track, hulls }, qualifiedPlanTrack) {
  const { source, time, rules } = view, command = draft?.input.command;
  const [ship] = hulls;
  if (!tools.orders || source.submitted || source.resolving || hulls.length !== 1 || ship.editable !== true ||
      command?.groups?.some(row => row.shipIds.includes(ship.id)) || command?.continue?.includes(ship.id) ||
      Commands.holdIds(command).includes(ship.id) || Play.holdStatus(view, ship, ship.flight?.startedAt)) return;
  const flight = ship.flight;
  if (flight?.mode === "strike" || (flight?.mode === "sequence" && Commands.sequenceInProgress(ship) &&
      flight.legs.slice(ship.flightProgress?.index ?? 0).some(leg => leg.mode === "strike"))) return;

  if (!exactStrikeContact(ship, track.id) ||
      Play.resolveReceiverContact(view, track.id, ship.id, { localOnly: true }).via !== "direct") return;
  const local = ship.receivedIntel.contacts[track.id], age = time - evidenceEpoch(local);
  if (!qualifiedPlanTrack(local, time) || !(age >= 0 && age <= 10) ||
      !(local.deliveredAt <= time) || local.receivedAt > time) return;
  const sigma = Commands.strikePositionSigma(local, time, rules.sensing?.assumedAcceleration);
  const { x, y } = strikeTrackPosition(local, time);
  if (sigma === null || !(sigma <= rules.blastRadius) || !(Math.hypot(x - ship.x, y - ship.y) <= rules.engagementRange)) return;

  const horizon = 60;
  return {
    stage: checkedCall(tools, "orders", { snapshotId, stage: true,
      ...(draft ? { draftId: draft.id } : {}), draftHash: draft?.hash ?? null,
      changes: [{ hulls: [ship.id], actions: [
        { action: "strike", contactId: `receiver:${JSON.stringify([ship.id, local.id])}`, horizon },
      ] }] }),
    review: "Optional: stages only. Use preview_draft with the returned draftId, snapshotId, shipId and the same horizon; then validate_draft and explicitly seal_draft if desired. Keep timed preview for wings or longer approaches.",
  };
}
function missileStrikeCue(tools, view, snapshotId, pendingDraft) {
  const at = { snapshotId }, draft = pendingDraft?.snapshotId === snapshotId ? pendingDraft : null;
  const command = draft?.input.command;
  if (!tools.preview_pattern || command?.patternStrike || command?.patternDetach) return;
  const { source, own, time, rules } = view;
  const missiles = own.filter(liveMissile);
  if (!missiles.length) return;
  const powered = missiles.filter(poweredMissile);
  if (!powered.length) return { status: "needs-powered-layer-0-warhead-hull",
    next: checkedCall(tools, "inspect", { ...at, kind: "ship", id: missiles[0].id, facet: "resources" }) };
  const occupied = quickStrikeOccupied(source, command);
  const byPicture = new Map();
  for (const ship of powered) if (!occupied.has(ship.id)) {
    const owner = picture(ship);
    if (!byPicture.has(owner)) byPicture.set(owner, []);
    byPicture.get(owner).push(ship);
  }
  if (!byPicture.size) return;
  const { qualifiedPlanTrack, missileGateMinDistanceKm } = require("./pattern-strike.js");
  const sources = new Map(own.filter(s => s.alive && s.layer === 0).map(s => [s.id, s]));
  let candidate, blocked;
  for (const track of source.contacts || []) {
    const receiver = sources.get(track.ownerId), hulls = receiver && byPicture.get(picture(receiver));
    if (!hulls || track.kind !== "track" || (track.layer ?? 0) !== 0 || track.mergedInto || track.supersededBy ||
        track.deliveredAt > time || track.receivedAt > time || evidenceEpoch(track) > time ||
        !fitsId(receiver.id, strikeTargetSchema.properties.sourceHullId) ||
        !fitsId(track.id, strikeTargetSchema.properties.contactId) || !exactStrikeContact(receiver, track.id)) continue;
    const local = receiver.receivedIntel.contacts[track.id];
    const listedBlocker = strikeCueBlocker(track, rules);
    const status = listedBlocker ?? strikeCueBlocker(local, rules);
    if (status) {
      blocked ??= { status, receiver, track: listedBlocker ? track : local };
      continue;
    }
    if (!qualifiedPlanTrack(track, time) || !qualifiedPlanTrack(local, time)) continue;
    const sigma = Commands.strikePositionSigma(track, time, rules.sensing?.assumedAcceleration);
    if (candidate && (sigma ?? Infinity) >= (candidate.sigma ?? Infinity)) continue;
    const { x, y } = strikeTrackPosition(track, time);
    // This optimistic reach bound screens examples only; the preview still checks the route.
    const selected = hulls.flatMap(ship => {
      const dx = x - ship.x, dy = y - ship.y, distance = Math.hypot(dx, dy);
      if (!(distance > missileGateMinDistanceKm && distance <= strikeExampleMaxDistanceKm)) return [];
      const closing = ((ship.vx - track.vx) * dx + (ship.vy - track.vy) * dy) / distance;
      const reach = 0.5 * ship.acceleration * strikeExampleReachSeconds ** 2 + Math.max(0, closing) * strikeExampleReachSeconds;
      return distance <= reach ? [{ ship, distance }] : [];
    }).sort((a, b) => a.distance - b.distance).slice(0, strikeHullsSchema.maxItems).map(({ ship }) => ship);
    if (selected.length) candidate = { receiver, track, hulls: selected, sigma };
  }
  if (!candidate) {
    const acquisition = missileAcquisitionCue(tools, view, [...sources.values()].filter(ship => byPicture.has(picture(ship))),
      snapshotId, draft, occupied);
    if (blocked) {
      const { status, receiver, track } = blocked;
      const sigma = Commands.strikePositionSigma(track, time, rules.sensing?.assumedAcceleration) ??
        (Number.isFinite(track.positionSigma) ? track.positionSigma : null);
      const inspect = checkedCall(tools, "inspect", { ...at, kind: "contact", facet: "acquisition", shipId: receiver.id, id: track.id });
      return { status, ...strikeRangeEvidence(track, time), positionSigmaKm: sigma,
        next: inspect, acquisition: acquisition ?? { inspect }, review: strikeCueRecovery(status) };
    }
    const missileIds = acquisition ? byPicture.get(picture(sources.get(acquisition.inspect.arguments.shipId))).map(s => s.id) :
      [...byPicture.values()].flatMap(hulls => hulls.map(s => s.id));
    const id = missileIds.sort()[0];
    const designation = missileDesignationCall(tools, snapshotId, id);
    return { status: "needs-fresh-receiver-local-range",
      designation, next: designation,
      ...(acquisition ? { acquisition } : {}) };
  }
  const { track, hulls, sigma } = candidate;
  // Rebind only the selected evidence; provenance does not rank independent tracks.
  const sourceHullId = strikePreviewSource(candidate, sources, time, rules, qualifiedPlanTrack);
  const wide = wideStrikeTrack(sigma, rules);
  const directDraft = !wide && directMissileDraft(tools, view, snapshotId, draft, candidate, qualifiedPlanTrack);
  return { status: wide ? "approach-only-wide-or-unknown-track" : "optional-preview",
    ...strikeRangeEvidence(track, time),
    positionSigmaKm: sigma === null ? null : Number(sigma.toFixed(1)),
    ...(directDraft ? { directDraft } : {}),
    ...strikePreviewHint(tools, { ...at, ...(draft ? { draftId: draft.id } : {}) }, time, hulls, sourceHullId, track, rules, source.timeLimit),
    previewBinding: "preview.arguments.target is exact; call preview as provided, no receiver lookup required.",
    coverage: "Review continuedShipIds. For custom reserves, sensor edits or required captain briefs, stage them before preview and include the draftId.",
    ...(draft ? {} : { openDraft: openStrikeDraft(tools, snapshotId, source) }),
    review: wide ? "Ranged, not bearing-only. Keep surface avoidance; do not infer a hit. Refresh local ranging before relying on terminal guidance." :
      "Example hulls and time; review before staging, then validate and seal separately." };
}
function missileDesignation(tools, view, { id, snapshotId }, pendingDraft) {
  const { source, own, rules, time } = view;
  const ship = own.find(s => s.id === id && liveMissile(s));
  if (!ship) throw Object.assign(correctable("INVALID_COMMAND", "Select a live own hull with a live warhead."),
    { issues: [{ code: "STRIKE_HULL", path: "id" }], recovery: "Inspect kind:ship for current own hull IDs." });
  const draft = pendingDraft?.snapshotId === snapshotId ? pendingDraft : null, command = draft?.input.command;
  const occupied = quickStrikeOccupied(source, command);
  let previewBlocker = source.submitted || source.resolving || ship.editable === false ? "orders-not-open" :
    command?.patternStrike || command?.patternDetach ? "draft-has-pattern" : occupied.has(id) ? "occupied" :
      !poweredMissile(ship) ? "needs-powered-layer-0-warhead-hull" : null;
  const { qualifiedPlanTrack, missileGateMinDistanceKm } = require("./pattern-strike.js");
  const contacts = ship.receivedIntel?.contacts, newer = (a, b) => !b ||
    (evidenceEpoch(a) ?? -Infinity) > (evidenceEpoch(b) ?? -Infinity) ||
    evidenceEpoch(a) === evidenceEpoch(b) && a.id < b.id;
  let ranged, blocked, unusable, bearing;
  for (const contactId in contacts) {
    const c = contacts[contactId];
    if (c.id !== contactId || (c.layer ?? 0) !== ship.layer || c.mergedInto || c.supersededBy ||
        c.deliveredAt > time || c.receivedAt > time || evidenceEpoch(c) > time) continue;
    const exact = exactStrikeContact(ship, contactId);
    if (c.kind === "track") {
      const status = exact && strikeCueBlocker(c, rules);
      if (status) {
        if (newer(c, blocked?.contact)) blocked = { contact: c, status, sigma:
          Commands.strikePositionSigma(c, time, rules.sensing?.assumedAcceleration) ??
          (Number.isFinite(c.positionSigma) ? c.positionSigma : null) };
        continue;
      }
      if (!exact || !qualifiedPlanTrack(c, time)) {
        if (newer(c, unusable)) unusable = c;
        continue;
      }
      const sigma = Commands.strikePositionSigma(c, time, rules.sensing?.assumedAcceleration);
      const { x, y } = strikeTrackPosition(c, time);
      const blocker = !fitsId(c.id, strikeTargetSchema.properties.contactId) ? "contact-id-not-previewable" :
        Math.hypot(ship.x - x, ship.y - y) <= missileGateMinDistanceKm ? "inside-approach-gate" : null;
      if (!ranged || Number(!!blocker) < Number(!!ranged.blocker) || !!blocker === !!ranged.blocker &&
          ((sigma ?? Infinity) < (ranged.sigma ?? Infinity) || sigma === ranged.sigma && newer(c, ranged.contact)))
        ranged = { contact: c, sigma, blocker };
    } else if (c.kind === "bearing" && exact && !c.suspect && newer(c, bearing)) bearing = c;
  }
  const helpers = own.filter(s => s.alive && s.layer === ship.layer && picture(s) === picture(ship));
  const acquisition = !ranged && !blocked && !unusable && bearing ? missileAcquisitionCue(tools, view, helpers, snapshotId, draft, occupied) : null;
  const cueId = acquisition?.inspect.arguments.id;
  const localCue = cueId && exactStrikeContact(ship, cueId) && contacts[cueId].kind === "bearing" ? acquisition : null;
  const selected = ranged ?? blocked;
  const contact = selected?.contact ?? unusable ?? (localCue ? contacts[cueId] : bearing);
  const rangeStatus = ranged ? wideStrikeTrack(ranged.sigma, rules) ? "wide-or-unknown-uncertainty" : "fresh-ranged" :
    blocked?.status ?? (unusable ? exactStrikeContact(ship, unusable.id) ? "stale-or-unusable-range" : "ambiguous-range" : null);
  const data = { status: rangeStatus ?? (bearing ? "bearing-only" : "no-evidence"),
    receiverId: id, contactId: contact?.id ?? null,
    ...designationEvidence(contact, time, selected ? selected.sigma :
      unusable ? Commands.strikePositionSigma(unusable, time, rules.sensing?.assumedAcceleration) : null),
    ...missileSensorCues(view, ship, qualifiedPlanTrack) };
  if (!ranged && blocked) data.review = strikeCueRecovery(blocked.status);
  previewBlocker ??= ranged?.blocker;
  if (previewBlocker) data.previewBlocker = previewBlocker;
  if (ranged && !previewBlocker) {
    Object.assign(data, strikePreviewHint(tools, { snapshotId, ...(draft ? { draftId: draft.id, draftHash: draft.hash } : {}) },
      time, [ship], id, contact, rules));
  } else if (localCue) {
    data.acquisition = localCue;
  } else {
    const sensors = helpers.filter(s => s.inventory?.some(m => m.type === "sensor" && m.hp > 0));
    const sensor = contact && exactStrikeContact(ship, contact.id) && sensors.find(s => exactStrikeContact(s, contact.id));
    data.acquisition = { ...(!sensors.length ? { noSamePictureSensor: true } : {}),
      inspect: checkedCall(tools, "inspect", { snapshotId, kind: "contact",
        ...(sensor ? { facet: "acquisition", shipId: sensor.id, id: contact.id } :
          sensors.length ? { facet: "apertures", shipId: sensors[0].id } : { facet: "picture", shipId: id }) }) };
  }
  return { kind: "ship", facet: missileDesignationFacet, snapshotId, id, data, next: null };
}
function quickStrikeBlocker(tools, { snapshotId }, slot, issue, shipId = slot?.shipId) {
  const { code, actual } = issue ?? {};
  const bodyId = issue?.bodyId ?? actual?.bodyId ?? actual?.impact?.bodyId;
  const legIndex = issue?.legIndex ?? actual?.legIndex ?? actual?.impact?.legIndex;
  const epoch = issue?.predictedTime ?? issue?.time ?? actual?.at ?? actual?.time ?? actual?.impact?.at;
  const phase = legIndex >= 3 ? "fallback" : legIndex === 2 ? "terminal" :
    legIndex === 0 || legIndex === 1 || ["SURFACE_BEFORE_GATE", "NO_SOLUTION_IN_SEARCH"].includes(code) ? "approach" :
    ["ARRIVAL_WINDOW_MISSED", "AXIS_NOT_MET"].includes(code) ? "gate" : "route";
  return {
    shipId, phase, code, ...(legIndex == null ? {} : { legIndex }),
    ...(bodyId ? { bodyId } : {}), ...(Number.isFinite(epoch) ? { epoch } : {}),
    next: checkedCall(tools, "inspect", bodyId ? { snapshotId, kind: "map", facet: "bodies", id: bodyId } :
      { snapshotId, kind: "flight", facet: "feasibility", id: shipId }),
    recovery: code === "STRIKE_EXIT_UNVERIFIED" ?
      "Try an earlier gate so the full fallback can be previewed; unassessed time is not clearance." :
      phase === "fallback" ?
        "Inspect the blocker, then revise this hull's overrides[].fallbackLegs or axisRad and preview the same hulls and target." :
        "Inspect this hull's approach or the named public body. Revise overrides[].axisRad, arrivalOffsetSeconds or arriveAt and preview again.",
  };
}
function quickOnboardRefresh(tools, binding, request, slots, own) {
  for (const { shipId, gate, terminalForecast } of slots) {
    const pass = terminalForecast?.qualification?.cvPass?.status;
    if (!gate || !Number.isFinite(terminalForecast?.startedAt) ||
        (pass !== "sigma-exceeds-effect-radius" && pass !== "uncertainty-unavailable")) continue;
    const prior = request.overrides?.find(row => row.shipId === shipId);
    if (prior?.terminalSensor === "active-at-arrival" ||
        !own.find(ship => ship.id === shipId)?.inventory?.some(m => m.type === "sensor" && m.hp > 0 && !m.payloadId)) continue;
    const edit = { ...prior, shipId, terminalSensor: "active-at-arrival" };
    const overrides = prior ? request.overrides.map(row => row === prior ? edit : row) : [...(request.overrides ?? []), edit];
    return { shipId, preview: checkedCall(tools, "preview_pattern", { ...binding, ...request, overrides }) };
  }
}
function quickLaterGate(tools, binding, request, result) {
  const { suggestedAt, latestRetryAt, arriveBy } = result.timeChoice;
  if (!(suggestedAt > result.arriveAt && suggestedAt <= latestRetryAt && (arriveBy === undefined || suggestedAt > arriveBy))) return;
  return { arriveBy: suggestedAt,
    preview: checkedCall(tools, "preview_pattern", { ...binding, ...request, arriveBy: suggestedAt }),
    review: (arriveBy === undefined ? "If the later gate fits your intent," : "No proposal passed within the tried window. If you can extend the deadline,") +
      " try the rated-boost estimate for the same wing. It is not a verified route or a terrain fix." };
}
function quickStrikeNext(tools, binding, request, result, observation, firstBlockers, subsetBinding, terminalRefresh, onboardRefresh,
  previewBinding, materialNominal, laterGate) {
  const call = (tool, args) => checkedCall(tools, tool, { ...binding, ...args });
  if (result.stageable) {
    const { earlierGateAt: arriveAt, proposalId } = result;
    const { arriveBy, ...exactRequest } = request;
    return {
      next: call("stage_pattern", { kind: "strike", proposalId }),
      ...(result.supportFor ? {
        stageAsIs: call("stage_pattern", { kind: "strike", proposalId: result.supportFor }),
        recovery: "Use next to stage strike + track retask, or stageAsIs for the original. Only staging edits the draft; validate and seal separately. " +
          "Same timing and held-track forecast. A new return, terminal success and survival are not forecast.",
      } : terminalRefresh?.preview ? {
        recovery: (terminalRefresh.basis === "held-track-expiry" ? "Held fix expires before terminal: " : "Wide terminal pass: ") +
          "use terminalRefresh.preview to review the same strike with the track retask, or use next to stage as-is. " +
          "The retask may emit without refreshing range.",
      } : terminalRefresh?.stage ? {
        recovery: (terminalRefresh.basis === "held-track-expiry" ? "Held fix expires before terminal: " : "Wide terminal pass: ") +
          "cue support with terminalRefresh.stage, then re-preview the same geometry with the returned draftId " +
          "(omit the old proposalId and draftHash). Or skip the cue and use next to stage as-is. A legal route establishes neither a terminal fix nor survival.",
      } : onboardRefresh ? {
        recovery: "Optional: compare onboardRefresh.preview before staging. Active sensing emits and may not deliver range; it does not resolve the held pass. " +
          "Use next to stage as-is, or review the replacement preview.",
      } : {}),
      ...(previewBinding && materialNominal && Number.isFinite(arriveAt) ? { earlierGate: { arriveAt,
        preview: checkedCall(tools, "preview_pattern", { ...previewBinding, ...exactRequest, proposalId, arriveAt }),
        review: "Optional exact earlier window; may not solve. Compare laser leads and held passes for the same hulls. " +
          "Incomplete screens are not clearance; lead is not exposure duration. No cover or survival forecast. " +
          "Original next stays available." } } : {}),
    };
  }
  const blocked = firstBlockers[0];
  if (laterGate && !result.issues.length &&
      result.slots.every(row => !row.validationIssue && (!row.issue || row.issue.actual?.ratedBoostMiss)))
    return { next: laterGate.preview, recovery: laterGate.review };
  if (!blocked && result.issues.length)
    return binding.draftId === undefined ?
      { next: openStrikeDraft(tools, binding.snapshotId, observation),
        recovery: "No draft exists. To change the default orders, open a draft, correct the reported issue and preview with its draftId." } :
      { next: checkedCall(tools, "read_draft", { draftId: binding.draftId, facet: "input" }),
        recovery: "Correct the reported issue in the local draft, then preview the same quick request again." };
  if (subsetBinding && blocked && !result.issues.length && firstBlockers.every(({ phase, code }) =>
    phase === "fallback" || (phase === "approach" && code === "NO_SOLUTION_IN_SEARCH"))) {
    const shipIds = result.slots.filter(row => row.flight && !row.issue && !row.validationIssue).map(row => row.shipId);
    if (shipIds.length && shipIds.length + firstBlockers.length === request.shipIds.length) {
      const { arriveBy, overrides, ...selection } = request;
      const retainedOverrides = overrides?.filter(row => shipIds.includes(row.shipId));
      return { next: checkedCall(tools, "preview_pattern", { ...subsetBinding, ...selection, shipIds, arriveAt: result.arriveAt,
        ...(arriveBy > result.arriveAt ? { arriveBy } : {}),
        ...(retainedOverrides?.length ? { overrides: retainedOverrides } : {}) }),
        recovery: "If you choose a smaller wing, use next for an independent preview of the locally solved hulls. " +
          "No hull has been removed and no orders have changed. To keep the excluded hulls in this strike, inspect their blockers and revise their approach. " +
          (firstBlockers.some(row => row.phase === "approach") ? "The bounded search does not rule out another approach. " : "") +
          "The gate radius and routes may change; stageable does not mean safe." };
    }
  }
  const { next, recovery } = blocked ?? quickStrikeBlocker(tools, binding, null, null, request.shipIds[0]);
  return { next, recovery };
}
function quickTerminalSubset(tools, binding, request, result, blockers) {
  if (!binding || !blockers.length || result.issues.length || !blockers.every(({ phase, code, bodyId }) =>
    phase === "terminal" && code === "PREDICTED_SURFACE_IMPACT" && bodyId)) return;
  const shipIds = [];
  for (const { shipId, gate, flight, issue, validationIssue, terminalForecast, exitForecast } of result.slots) {
    if (!gate || !flight || issue) return;
    if (validationIssue) {
      const terminal = terminalForecast?.issue;
      if (terminal?.legIndex !== 2 || terminal.code !== validationIssue.code || terminal.bodyId !== validationIssue.bodyId) return;
    } else {
      if (terminalForecast?.issue?.code === "PREDICTED_SURFACE_IMPACT" || exitForecast?.status === "blocked") return;
      shipIds.push(shipId);
    }
  }
  if (!shipIds.length || shipIds.length + blockers.length !== request.shipIds.length) return;
  const { arriveBy, overrides, ...selection } = request;
  const retainedOverrides = overrides?.filter(row => shipIds.includes(row.shipId));
  return {
    preview: checkedCall(tools, "preview_pattern", { ...binding, ...selection, shipIds, arriveAt: result.arriveAt,
      ...(arriveBy > result.arriveAt ? { arriveBy } : {}),
      ...(retainedOverrides?.length ? { overrides: retainedOverrides } : {}) }),
    review: "Optional smaller wing. Re-preview the locally solved hulls at the reviewed time; the gate or routes may change. No hull has been removed or given orders.",
  };
}
function sameClockStrikeEdit(tools, binding, request, result, shipId, edit) {
  const { arriveBy, overrides: prior = [], ...selection } = request;
  const index = prior.findIndex(row => row.shipId === shipId);
  const overrides = prior.slice();
  const overrideIndex = index === -1 ? overrides.length : index;
  overrides[overrideIndex] = { ...overrides[overrideIndex], shipId, ...edit };
  return { overrideIndex, preview: checkedCall(tools, "preview_pattern", {
    ...binding, ...selection, arriveAt: result.arriveAt, overrides, proposalId: result.proposalId,
  }) };
}
function quickTerrainRetry(tools, binding, request, result, observation) {
  const { target, gateRadiusKm } = result;
  for (const slot of result.slots) {
    if (slot.issue?.code !== "SURFACE_BEFORE_GATE") continue;
    const { shipId, arriveAt, axisRad: failed } = slot, { bodyId } = slot.issue.actual ?? {};
    const ship = observation.own.find(ship => ship.id === shipId);
    const body = observation.bodies.find(body => body.id === bodyId);
    if (!ship || !body) continue;
    const { bodyPose } = require("./system-model.js");
    const pose = bodyPose(observation.bodies, bodyId, arriveAt), elapsed = arriveAt - target.stateAt;
    const x = target.x + target.vx * elapsed - pose.x, y = target.y + target.vy * elapsed - pose.y;
    const sx = ship.x - pose.x, sy = ship.y - pose.y;
    const radius = gateRadiusKm - Math.min(.025, gateRadiusKm / 4);
    const clearanceRadius = body.radius + (ship.radius ?? 0);
    // This chord ranks alternatives against one fixed arrival pose; it is not the boost-and-coast path.
    const estimate = axisRad => {
      const px = x + radius * Math.cos(axisRad), py = y + radius * Math.sin(axisRad);
      const dx = px - sx, dy = py - sy, length = Math.hypot(dx, dy);
      const t = length ? Math.max(0, Math.min(1, -(sx * dx + sy * dy) / (length * length))) : 0;
      return { pointGap: Math.hypot(px, py) - clearanceRadius, chordGap: Math.hypot(sx + dx * t, sy + dy * t) - clearanceRadius, length };
    };
    const prior = estimate(failed);
    const outward = Math.atan2(y, x), towardHull = Math.atan2(sy - y, sx - x);
    let best;
    for (const bearing of [towardHull, outward, outward - Math.PI / 4, outward + Math.PI / 4, outward - Math.PI / 2, outward + Math.PI / 2]) {
      const axisRad = Math.atan2(Math.sin(bearing), Math.cos(bearing));
      if (Math.cos(axisRad - failed) > 1 - 1e-10) continue;
      const { pointGap, chordGap, length } = estimate(axisRad);
      if (!(pointGap >= .1 && chordGap > prior.chordGap + .1)) continue;
      if (!best || chordGap > best.chordGap || chordGap === best.chordGap && length < best.length)
        best = { axisRad, chordGap, length };
    }
    if (!best) continue;
    return {
      shipId, bodyId, arriveAt,
      preview: sameClockStrikeEdit(tools, binding, request, result, shipId, { axisRad: best.axisRad }).preview,
      review: "Optional new preview. The gate point clears the named body at this arrival; the straight chord from the own start improves estimated clearance against that fixed pose only. No moving-body path, boost feasibility, other terrain or terminal was checked.",
    };
  }
}
function quickExitRetry(tools, binding, request, result, observation) {
  for (const slot of result.slots) {
    const { shipId, validationIssue, gate, exitForecast, acceleration } = slot;
    const override = request.overrides?.find(row => row.shipId === shipId);
    if (override?.fallbackLegs || !gate || validationIssue?.code !== "PREDICTED_SURFACE_IMPACT" ||
        validationIssue.legIndex !== 3 || exitForecast?.status !== "blocked") continue;
    const { bodyId } = validationIssue, { startedAt, requiredThrough, issue, retryState } = exitForecast;
    if (issue?.bodyId !== bodyId || !(issue.time > startedAt) || !retryState ||
        !observation.bodies.some(body => body.id === bodyId)) continue;
    const { clearanceKm, outwardHeadingRad: heading, radialSpeedKmS } = retryState;
    if (![startedAt, requiredThrough, clearanceKm, heading, radialSpeedKmS, acceleration].every(Number.isFinite) ||
        !(acceleration > 0)) continue;
    const burnSeconds = 60, coastSeconds = Math.max(60, Math.ceil(requiredThrough - startedAt - burnSeconds));
    if (burnSeconds + coastSeconds > Commands.quickFallbackMaxSeconds ||
        (observation.timeLimit != null && startedAt + burnSeconds + coastSeconds > observation.timeLimit)) continue;
    // One body-frame brake estimate rejects poor candidates; the real preview checks moving surfaces and guidance.
    const brakeSeconds = Math.max(0, -radialSpeedKmS / acceleration);
    const brakeDistance = .5 * acceleration * brakeSeconds ** 2;
    if (brakeSeconds >= burnSeconds || clearanceKm - brakeDistance <= .1) continue;
    const fallbackLegs = [{ mode: "burn", heading, power: 1, duration: burnSeconds }, { mode: "coast", duration: coastSeconds }];
    return { shipId, bodyId, startedAt, status: "unverified-proposed-fallback",
      preview: sameClockStrikeEdit(tools, binding, request, result, shipId, { fallbackLegs }).preview,
      review: "Same wing and selected clock. Rated outward burn then coast for this hull only; edit its fallback legs if needed. Re-preview the full route. No terrain clearance or terminal success verified.",
    };
  }
}
function quickExitEdit(tools, binding, request, result, blockers) {
  const blocker = blockers.find(({ phase, code }) => phase === "fallback" && code === "PREDICTED_SURFACE_IMPACT");
  if (!blocker) return;
  const { shipId, bodyId } = blocker;
  const { overrideIndex, preview } = sameClockStrikeEdit(tools, binding, request, result, shipId);
  return { shipId, bodyId, preview, editPath: ["overrides", overrideIndex, "fallbackLegs"],
    review: "Edit fallbackLegs at editPath before calling preview. No replacement was estimated. Keep the same wing and selected clock; preview checks all phases. Nothing staged." };
}
function quickStrikeRefresh(tools, binding, draft, result, observation, previewBinding) {
  const { expiredBy, acquisition } = Play.strikeTerminalRefresh(observation, draft.input.command, result.slots, !!tools.orders);
  if (!acquisition) return;
  const { shipId, contactId, settings, moduleId, fixedTrack, reason, noSamePictureSensor, missileShipId, evidenceNow } =
    acquisition;
  const { snapshotId } = binding;
  const inspect = checkedCall(tools, "inspect", { snapshotId, kind: "contact", shipId,
    ...(contactId ? { id: contactId, facet: "acquisition" } : { facet: "apertures" }) });
  const prospective = fixedTrack && result.stageable;
  const preview = prospective && previewBinding && !result.supportFor ? checkedCall(tools, "preview_pattern", {
    ...previewBinding, kind: strikeSupportTopic, proposalId: result.proposalId,
  }) : undefined;
  const stage = settings && !prospective ? checkedCall(tools, "orders", {
    ...binding, stage: true, draftHash: draft.origin ? null : draft.hash,
    changes: [{ hulls: [shipId], actions: [{ action: "sensor", settings }] }],
  }) : undefined;
  const expiry = expiredBy.has(missileShipId);
  return {
    status: result.supportFor ? "prospective-track-retask" : stage || preview ? "optional-sensor-cue" :
      contactId ? "inspect-only" : noSamePictureSensor ? "unavailable" : "unknown",
    missileShipId, evidenceNow, delivery: "not-forecasted", inspect, ...(stage ? { stage, ...(moduleId ? { moduleId } : {}) } : {}),
    ...(preview ? { preview } : {}),
    ...(expiry ? { basis: "held-track-expiry" } : {}),
    ...(result.stageable ? {} : { scope: "This proposal remains blocked for staging." }),
    review: (stage || preview || result.supportFor ?
      (fixedTrack ? "Track replaces fixed scanning at the same set width and duty; a lost cue can open wide. " : "") +
      "Active cue emits and may miss." + (result.stageable ? "" :
        " It cannot clear the route. Staging stales this proposal; re-preview with the returned draftId.") :
      (noSamePictureSensor ? "No live sensor in the sampled missile picture. " :
        contactId ? `${reason ?? "No compatible sensor edit offered for this snapshot/draft."} ` : "No exact local ranged cue found on a sensor. ") +
      "Inspect current apertures/evidence.") +
      (evidenceNow.configuredAperture ? " Aperture settings do not establish coverage or survival." : "") +
      (expiry ? " Held fix expires before sampled terminal entry. Recheck range on actual delivery." : ""),
  };
}
function quickStrikeCoGateWarning(result, blastRadiusReferenceKm) {
  const { stageable, gateRadiusKm, transitionResolutionSeconds: timeReferenceSeconds } = result;
  if (!stageable || !(gateRadiusKm > 0 && timeReferenceSeconds > 0 && blastRadiusReferenceKm > 0)) return;
  const marks = result.slots.filter(slot => slot.flight && !slot.issue && !slot.validationIssue &&
    Number.isFinite(slot.gate?.at) && Number.isFinite(slot.gate.axisRad));
  const pairs = [];
  let omittedPairs = 0;
  for (let i = 0; i < marks.length; i++) for (let j = i + 1; j < marks.length; j++) {
    const a = marks[i], b = marks[j];
    const crossingIntervalSeconds = Math.abs(a.gate.at - b.gate.at);
    if (crossingIntervalSeconds > timeReferenceSeconds) continue;
    // Both marks lie on the same gate circle, relative to the plan track at their respective crossings.
    const chordKm = 2 * gateRadiusKm * Math.abs(Math.sin((a.gate.axisRad - b.gate.axisRad) / 2));
    if (chordKm > blastRadiusReferenceKm) continue;
    if (pairs.length < 3) pairs.push({ shipIds: [a.shipId, b.shipId], crossingIntervalSeconds, chordKm });
    else omittedPairs++;
  }
  if (pairs.length) return {
    pairs, omittedPairs, timeReferenceSeconds, blastRadiusReferenceKm,
    review: "Own target-relative gate marks only; no time-matched separation, friendly clearance, collision or detonation forecast. " +
      "Use preview_pattern to review overrides[].axisRad, overrides[].arrivalOffsetSeconds or a smaller wing.",
  };
}
function quickLaserTimes(risk, boundaryAt) {
  if (!risk || risk.from !== boundaryAt || !Number.isFinite(risk.through)) return {};
  const within = at => Number.isFinite(at) && at >= boundaryAt && at <= risk.through ? at : undefined;
  return { nominal: within(risk.firstExposureAt), possible: within(risk.firstPossibleExposureAt) };
}
function laserVsTerminal(at, terminalAt) {
  return !Number.isFinite(at) || !Number.isFinite(terminalAt) ? "unknown" :
    at < terminalAt ? "before" : at === terminalAt ? "at" : "after";
}
function quickStrikeLaserReview(slots, boundaryAt) {
  const atStart = "nominally inside at planning start", later = "nominal later", expanded = "expanded-only (3σ)";
  const groups = { [atStart]: null, [later]: null, [expanded]: null };
  let affectedSlots = 0, incomplete = 0, materialNominal = false;
  for (const { flight, issue, validationIssue, terminalForecast, defensiveExposure: risk } of slots) {
    const terminalAt = terminalForecast?.startedAt;
    if (!flight || issue || validationIssue || !Number.isFinite(terminalAt) || terminalAt < boundaryAt) {
      incomplete++;
      continue;
    }
    if (terminalAt === boundaryAt) continue;
    if (!risk || risk.from !== boundaryAt) {
      incomplete++;
      continue;
    }
    const complete = risk.through >= terminalAt && risk.unassessedSeconds === 0;
    if (!complete || !["conditional-crossing", "outside-sampled-envelope"].includes(risk.status)) incomplete++;

    const { nominal, possible } = quickLaserTimes(risk, boundaryAt);
    const nominalBefore = laserVsTerminal(nominal, terminalAt) === "before";
    if (!nominalBefore && laserVsTerminal(possible, terminalAt) !== "before") continue;
    const at = nominalBefore ? nominal : possible, lead = terminalAt - at;
    materialNominal ||= nominalBefore && lead >= 30;
    const label = !nominalBefore ? expanded : at === boundaryAt ? atStart : later;
    const band = groups[label] ??= { count: 0, lowAt: at, highAt: at, lowLead: lead, highLead: lead };
    band.count++;
    band.lowAt = Math.min(band.lowAt, at);
    band.highAt = Math.max(band.highAt, at);
    band.lowLead = Math.min(band.lowLead, lead);
    band.highLead = Math.max(band.highLead, lead);
    affectedSlots++;
  }
  if (!affectedSlots && !incomplete) return;
  const display = n => Number(n.toFixed(3));
  const epoch = n => n > boundaryAt && display(n) === display(boundaryAt) ?
    `t${display(boundaryAt)}+<0.001s` : `t${display(n)}`;
  const range = (low, high) => low === high ? low : `${low}–${high}`;
  const parts = Object.entries(groups).flatMap(([label, g]) => g ?
    [`${g.count} ${label} ${range(epoch(g.lowAt), epoch(g.highAt))} ` +
      `(${range(display(g.lowLead) || "<0.001", display(g.highLead) || "<0.001")} s)`] : []);
  if (incomplete) parts.push(`${incomplete} not fully assessed`);
  return { materialNominal, preTerminalLaser: { affectedSlots,
    review: (affectedSlots ? "Laser proxy (lead before forecast terminal): " : "Laser proxy: ") +
      parts.join("; ") + (affectedSlots ? ". Review protection/timing. Not a fire forecast." : ". Not clearance.") } };
}
function quickStrikeCheckpoint(result, readiness, terminalRefresh, preTerminalLaser, coGateWarning) {
  const { sourceHullId, contactId } = result.target;
  const effectRadiusKm = result.slots.find(slot => slot.terminalForecast?.qualification)?.terminalForecast.qualification.cvPass?.effectRadiusKm;
  const support = result.supportRetask ? { status: "selected", retask: result.supportRetask } :
    terminalRefresh?.stage || terminalRefresh?.preview ? { status: "available" } :
    { status: terminalRefresh?.status === "unavailable" ? "unavailable" : "unknown" };
  return {
    route: result.stageable ? "stageable-route-only" : "blocked",
    schedule: { gateAt: result.arriveAt, toleranceSeconds: result.toleranceSeconds },
    designation: { sourceHullId, contactId }, support, ...(effectRadiusKm === undefined ? {} : { effectRadiusKm }),
    scope: "Held receiver-local evidence; no future returns, fusing, hit, friendly clearance, defense or survival forecast. " +
      "Pass age/σ at evaluation, not at closest approach. Public surfaces only, through the shown epochs." +
      (result.stageable ? "" : " A bounded search failure does not prove unreachability."),
    ...(preTerminalLaser ? { preTerminalLaser } : {}),
    ...(coGateWarning ? { coGateWarning } : {}),
    hulls: readiness,
  };
}
function quickStrikeSurfaces(slot, blocker, terminalAt) {
  const { arriveAt, exitForecast: exit, terminalForecast: terminal, strikeSurface = [] } = slot;
  const surface = (sample, end, reached, complete, issue, requiredThrough) => {
    const impact = issue?.code === "PREDICTED_SURFACE_IMPACT" || issue?.code === "SURFACE_BEFORE_GATE" ||
      issue?.code === "EXPECTED_SURFACE_LOSS" ? issue : undefined;
    const through = sample?.through === undefined ? undefined : Math.min(sample.through, end ?? Infinity);
    const closest = Number.isFinite(sample?.km) && sample.at <= through ?
      { minKm: Number(sample.km.toPrecision(5)), bodyId: sample.bodyId, at: sample.at } : {};
    if (impact) return { status: impact.code === "EXPECTED_SURFACE_LOSS" ? "expected-loss" : "blocked",
      ...closest, impactBodyId: impact.bodyId, impactAt: impact.time ?? impact.epoch, through };
    if (!reached) return { status: "not-assessed" };
    if (complete && Number.isFinite(through) && through >= (requiredThrough ?? end) - 1e-8 && closest.minKm > 0)
      return { status: "clear-through", ...closest, through };
    return { status: "unknown", ...closest, through, ...(requiredThrough === undefined ? {} : { requiredThrough }) };
  };
  const inPhase = (issue, phase) => issue && (phase === "approach" ? issue.legIndex < 2 :
    phase === "terminal" ? issue.legIndex === 2 : issue.legIndex >= 3);
  const issueAt = phase => blocker?.phase === phase && ["PREDICTED_SURFACE_IMPACT", "SURFACE_BEFORE_GATE"].includes(blocker.code) ? blocker :
    [slot.warning, terminal?.issue, exit?.issue].find(issue => inPhase(issue, phase) &&
      ["PREDICTED_SURFACE_IMPACT", "EXPECTED_SURFACE_LOSS"].includes(issue.code));
  return {
    approach: surface(strikeSurface[0], arriveAt, !!slot.flight || Number.isFinite(strikeSurface[0]?.through), true, issueAt("approach")),
    terminalSurface: surface(strikeSurface[1], terminal?.through, Number.isFinite(terminalAt), true, issueAt("terminal")),
    fallbackSurface: surface(strikeSurface[2], exit?.through, Number.isFinite(exit?.startedAt),
      exit?.status === "clear-through-preview", issueAt("fallback"), exit?.requiredThrough),
  };
}
function quickHeldEntry(localEvidence, gateAt, terminalAt, maxAgeSeconds) {
  if (!Number.isFinite(terminalAt)) return { status: "not-assessed" };
  if (localEvidence?.status === "no-qualified-local-fix") return { status: "no-local-fix" };
  if (localEvidence?.status !== "qualified" ||
      ![gateAt, localEvidence.measuredAt, maxAgeSeconds].every(Number.isFinite)) return { status: "unknown" };
  const ageSeconds = terminalAt - localEvidence.measuredAt;
  return { status: ageSeconds > maxAgeSeconds ? "over-age-limit" : "within-age-limit", ageSeconds, maxAgeSeconds };
}
function widePassEvidence(localEvidence, effectRadiusKm) {
  const sigma = localEvidence?.positionSigmaKm;
  if (localEvidence?.status !== "qualified" || !Number.isFinite(sigma) || sigma < 0 || !Number.isFinite(effectRadiusKm))
    return "wide/now-unknown";
  return sigma <= effectRadiusKm ? "wide/now-within" : "wide/now-wide";
}
function quickStrikeReadiness(slots, own, firstBlockers, next, boundaryAt) {
  const blockers = new Map(firstBlockers.map(row => [row.shipId, row]));
  return slots.map(slot => {
    const { shipId, arrivalOffsetSeconds, flight, gate, localEvidence, terminalSensor, sensorDueAt,
      terminalForecast: terminal, exitForecast: exit, defensiveExposure: risk } = slot;
    const blocker = blockers.get(shipId);
    const inventory = own.find(ship => ship.id === shipId)?.inventory;
    const liveDeceivers = inventory?.reduce((count, m) => count + Number(m.type === "deceiver" && m.hp > 0), 0) ?? null;
    const { latch, cvPass, armingGate } = terminal?.qualification ?? {};
    const pass = terminal?.estimatedPass;
    const nominal = cvPass?.nominal === "within-effect-radius";
    const terminalAt = terminal?.startedAt;
    const fallbackAt = exit?.startedAt ?? terminal?.fallbackAt;
    const { nominal: nominalLaserAt, possible: possibleLaserAt } = quickLaserTimes(risk, boundaryAt);
    const firstLaserAt = Math.min(nominalLaserAt ?? Infinity, possibleLaserAt ?? Infinity);
    return {
      shipId, offsetSeconds: arrivalOffsetSeconds, route: blocker ? "blocked" : flight ? "locally-solved" : "unassessed",
      ...(blocker ? { phase: blocker.phase, code: blocker.code, bodyId: blocker.bodyId, blockAt: blocker.epoch,
        recovery: blocker.retry ?? (next === blocker.next || next.tool === "preview_pattern" && next.arguments.shipIds?.includes(shipId) ?
          "next" : "firstBlockers.next") } : {}),
      ...quickStrikeSurfaces(slot, blocker, terminalAt),
      localContactId: localEvidence?.contactId, localAgeSeconds: localEvidence?.ageSeconds,
      ...(localEvidence?.status === "no-qualified-local-fix" ? { localFix: "unavailable" } : {}),
      heldAtEntry: quickHeldEntry(localEvidence, gate?.at, terminalAt, armingGate?.maxAgeSeconds),
      ...(terminalSensor ? { terminalSensor, sensorDueAt } : {}),
      gateAt: gate?.at, terminalAt,
      latch: latch?.status ?? "not-assessed", latchAt: latch?.at ?? undefined,
      pass: nominal ? "within-radius" : cvPass?.nominal === "outside-effect-radius" ? "outside-radius" : "not-sampled",
      passAt: pass?.at, missKm: pass?.missKm, passSigmaKm: pass?.positionSigmaKm ?? undefined,
      passEvalAgeSeconds: pass?.ageSeconds ?? undefined,
      evidence: cvPass?.status === "sigma-exceeds-effect-radius" ? widePassEvidence(localEvidence, cvPass.effectRadiusKm) :
        cvPass?.status === "sigma-within-effect-radius" ? "sigma-within-radius" :
        cvPass?.status === "uncertainty-unavailable" ? "sigma-unavailable" : "not-sampled",
      liveDeceivers,
      laser: risk?.status ?? "not-assessed",
      laserVsTerminal: laserVsTerminal(firstLaserAt, terminalAt),
      ...(Number.isFinite(fallbackAt) ? { fallbackAt, fallbackCause: terminal?.fallbackCause,
        fallback: nominal && terminal?.fallbackCause === "GOAL_TIMEOUT" ? "conditional-runout" : terminal?.status } : {}),
    };
  });
}
function compactStrikeIssue(issue) {
  if (!issue) return;
  const value = v => !object(v) ? v : {
    at: v.at, time: v.time, axisRad: v.axisRad, arriveAt: v.arriveAt, toleranceSeconds: v.toleranceSeconds,
    missKm: v.missKm, maxMissKm: v.maxMissKm, arrivalMissKm: v.arrivalMissKm, ratedBoostMiss: v.ratedBoostMiss,
    suggestedAt: v.suggestedAt,
    bodyId: v.bodyId, legIndex: v.legIndex,
    ...(v.impact ? { impact: { at: v.impact.at, bodyId: v.impact.bodyId, legIndex: v.impact.legIndex } } : {}),
  };
  return { code: issue.code, legIndex: issue.legIndex, bodyId: issue.bodyId, predictedTime: issue.predictedTime ?? issue.time,
    actual: value(issue.actual), limit: value(issue.limit) };
}
function compactStrikeSlot({ shipId, status, arriveAt, axisRad, localEvidence, terminalSensor, sensorDueAt, gate, terminalForecast,
  defensiveExposure, exitForecast, surfaceClearance, issue, warning }) {
  return {
    shipId, status, arriveAt, axisRad, localEvidence, terminalSensor, sensorDueAt, defensiveExposure,
    ...(gate ? { gate: { at: gate.at, axisRad: gate.axisRad } } : {}),
    ...(terminalForecast ? { terminalForecast: { status: terminalForecast.status, startedAt: terminalForecast.startedAt,
      armedAt: terminalForecast.armedAt, through: terminalForecast.through, fallbackAt: terminalForecast.fallbackAt,
      fallbackCause: terminalForecast.fallbackCause, estimatedPass: terminalForecast.estimatedPass,
      qualification: terminalForecast.qualification,
      issue: compactStrikeIssue(terminalForecast.issue) } } : {}),
    ...(exitForecast ? { exitForecast: { status: exitForecast.status, through: exitForecast.through,
      requiredThrough: exitForecast.requiredThrough, issue: compactStrikeIssue(exitForecast.issue) } } : {}),
    ...(surfaceClearance ? { surfaceClearance: { km: surfaceClearance.km, bodyId: surfaceClearance.bodyId,
      through: surfaceClearance.through, basis: surfaceClearance.basis } } : {}),
    issue: compactStrikeIssue(issue), warning: compactStrikeIssue(warning),
  };
}
function packStrikeReview(review) {
  const { hulls, ...lead } = review;
  const fields = rows => [...new Set(rows.flatMap(row => Object.keys(row).filter(key => row[key] !== undefined)))];
  const keys = fields(hulls);
  const sharedHull = Object.fromEntries(keys.flatMap(key => {
    const value = hulls[0][key];
    return value != null && typeof value !== "object" && hulls.every(row => row[key] === value) ? [[key, value]] : [];
  }));
  const columns = {
    hull: keys.filter(key => !Object.hasOwn(sharedHull, key)),
    surface: fields(hulls.flatMap(row => [row.approach, row.terminalSurface, row.fallbackSurface])),
    heldAtEntry: fields(hulls.map(row => row.heldAtEntry)),
  };
  const cells = (row, keys) => {
    const values = keys.map(key => row[key] ?? null);
    while (values.length && values.at(-1) === null) values.pop();
    return values;
  };
  const nested = { approach: columns.surface, terminalSurface: columns.surface, fallbackSurface: columns.surface,
    heldAtEntry: columns.heldAtEntry };
  const rows = hulls.map(row => cells(Object.fromEntries(columns.hull.map(key =>
    [key, nested[key] ? cells(row[key], nested[key]) : row[key]])), columns.hull));
  return { ...lead, sharedHull, columns, hulls: rows };
}
function fitStrikeReview(review, fits, activeShipId, packed) {
  if (!review?.hulls?.length || fits(review)) return review;
  packed ??= packStrikeReview(review);
  if (fits(packed)) return packed;
  const { hulls } = review;
  const priority = row => row.route === "blocked" ? 2 : Number(row.fallbackSurface.status === "unknown" ||
    row.heldAtEntry.status === "over-age-limit" || row.shipId === activeShipId);
  const order = hulls.map((row, i) => ({ i, priority: priority(row) })).sort((a, b) => a.priority - b.priority);
  const omitted = new Set();
  for (const { i } of order) {
    omitted.add(i);
    review = { ...packed, hulls: packed.hulls.filter((_, j) => !omitted.has(j)), omittedHulls: omitted.size };
    if (fits(review)) break;
  }
  return review;
}
function fitStrikeHandoff(summary, limit) {
  const { strikeReview } = summary;
  if (!strikeReview?.decisionCheckpoint) return summary;
  summary.strikeReview = { ...strikeReview };
  summary.strikeReview.decisionCheckpoint = fitStrikeReview(strikeReview.decisionCheckpoint, value => {
    summary.strikeReview.decisionCheckpoint = value;
    return utf8(summary) <= limit;
  });
  return summary;
}
function strikePreviewSummary(result, budget = 16384) {
  const { shipId, start, end, basis, proposalId, stageable, awaitingOrders, continuedShipIds, issues, slots, timeChoice,
    defensiveExposureBasis, friendlyClearance, gateRadiusKm, next, recovery, decisionReview, firstBlockers, terrainRetry, exitRetry,
    exitEdit, laterGate, terminalSubset, terminalRefresh, onboardRefresh, earlierGate, comparisonOf, supportFor, stageAsIs, draftRevision } = result;
  if (typeof stageable !== "boolean" || !Array.isArray(slots)) return shipId ? { shipId, start, end, basis } : {};
  const { kind, sourceHullId, contactId, bodyId, age, measuredAt } = result.target ?? {};
  const earlierLink = earlierGate && { arriveAt: earlierGate.arriveAt, readPath: ["earlierGate", "preview"] };
  const laterLink = laterGate && { arriveBy: laterGate.arriveBy, readPath: ["laterGate", "preview"] };
  const summary = { ...(decisionReview ? { decisionReview } : { scope: result.scope }),
    next, recovery, ...(onboardRefresh ? { onboardRefresh } : {}), proposalId, stageable, comparisonOf,
    ...(supportFor ? { supportFor, stageAsIs, draftRevision } : {}),
    terrainRetry, exitRetry, exitEdit, laterGate: laterLink, firstBlockers, terminalRefresh, ...(earlierLink ? { earlierGate: earlierLink } : {}),
    ...(terminalSubset ? { terminalSubset } : {}),
    awaitingOrders, continuedShipIds,
    target: { kind, sourceHullId, contactId, bodyId, age, measuredAt }, friendlyClearance,
    ...(timeChoice ? { arriveAt: result.arriveAt, gateRadiusKm, timeChoice } : {}), defensiveExposureBasis,
    slots: slots.map(({ shipId, status, arriveAt, axisRad, gate, localEvidence, terminalSensor, sensorDueAt, terminalForecast, exitForecast, surfaceClearance,
      defensiveExposure, validationIssue, issue, warning, warnings }) =>
      ({ shipId, status, arriveAt, axisRad, localEvidence, terminalSensor, sensorDueAt, gate, terminalForecast, defensiveExposure, exitForecast,
        surfaceClearance, issue: validationIssue ?? issue, warning: warning ?? warnings?.[0] })), issues };
  const limit = budget - 1024;
  const withTimingCalls = () => {
    if (earlierGate) {
      summary.earlierGate = earlierGate;
      if (utf8(summary) > limit) summary.earlierGate = earlierLink;
      if (utf8(summary) > limit && !terminalRefresh?.preview) delete summary.earlierGate;
    }
    if (laterGate) {
      summary.laterGate = laterGate;
      if (utf8(summary) > limit) summary.laterGate = laterLink;
    }
    return summary;
  };
  if (utf8(summary) <= limit) return withTimingCalls();
  summary.slots = summary.slots.map(compactStrikeSlot);
  summary.issues = issues?.map(compactStrikeIssue);
  if (timeChoice?.requestedSlots)
    summary.timeChoice = { ...timeChoice, requestedSlots: timeChoice.requestedSlots.map(compactStrikeSlot) };
  if (utf8(summary) > limit) delete summary.defensiveExposureBasis;
  // Retain paired slot rows ahead of verbose diagnostics; the exact rows remain on the retained result.
  const count = slots.length;
  while (summary.slots.length && utf8(summary) > limit) {
    const omittedSlots = count - (summary.slots.length - 1);
    summary.slots.pop();
    summary.timeChoice?.requestedSlots?.pop();
    summary.omittedSlots = omittedSlots;
  }
  if (decisionReview && utf8(summary) > limit) {
    // Pack the whole wing first so the same review can travel with the exact recovery calls.
    const packed = summary.decisionReview = packStrikeReview(decisionReview);
    if (utf8(summary) <= limit) return withTimingCalls();
    // Keep exact actions and the decision review ahead of raw diagnostics.
    for (const [field, omitted] of [["firstBlockers", "omittedFirstBlockers"], ["continuedShipIds", "omittedContinuedShipIds"],
      ["awaitingOrders", "omittedAwaitingOrders"], ["issues", "omittedIssues"]]) {
      if (utf8(summary) <= limit) break;
      if (!summary[field]?.length) continue;
      // A smaller-wing next replaces the lead blocker inspection, so keep that exact call inline.
      const keep = field === "firstBlockers" && next?.tool === "preview_pattern" && next.arguments.shipIds.length < count ? 1 : 0;
      if (summary[field].length === keep) continue;
      summary[omitted] = summary[field].length - keep;
      if (keep) summary[field] = summary[field].slice(0, keep);
      else delete summary[field];
    }
    if ((terrainRetry || exitRetry || exitEdit) && utf8(summary) > limit) delete summary.recovery;
    for (const field of ["friendlyClearance", "target", "timeChoice"]) {
      if (utf8(summary) <= limit) break;
      delete summary[field];
    }
    summary.decisionReview = fitStrikeReview(decisionReview, value => {
      summary.decisionReview = value;
      return utf8(summary) <= limit;
    }, terminalRefresh?.missileShipId, packed);
  }
  return withTimingCalls();
}

module.exports = {
  commanderDesignations,
  checkStagedTaskGroups,
  object,
  utf8,
  missileStrikeTopic,
  strikeSupportTopic,
  missileDesignationFacet,
  checkedCall,
  draftRouteBlocker,
  defaultRolloutDuration,
  openStrikeDraft,
  unstageStrikeCall,
  strikeHulls,
  missileStrikeRules,
  quickStrikePropulsionRecovery,
  missileStrikeCue,
  missileDesignation,
  quickStrikeBlocker,
  quickOnboardRefresh,
  quickLaterGate,
  quickStrikeNext,
  quickTerminalSubset,
  quickTerrainRetry,
  quickExitRetry,
  quickExitEdit,
  quickStrikeRefresh,
  quickStrikeCoGateWarning,
  quickStrikeLaserReview,
  quickStrikeCheckpoint,
  quickStrikeReadiness,
  fitStrikeHandoff,
  strikePreviewSummary,
};
