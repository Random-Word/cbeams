"use strict";
const { isDeepStrictEqual } = require("node:util");
const { issue } = require("./pattern-schema.js");
const Formation = require("./system-formation.js");
const PatternLinks = require("./pattern-links.js");

const byKey = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const reject = (path, actual, bound, recovery, code = "PATTERN_BIND") => { throw issue(path, actual, bound, recovery, code); };

function frameAngle(S, w, lead, frame, inputs) {
  if (frame.kind === "contactBearing")
    reject("$.formation.frame", frame.kind, ["map", "leadVelocity", "bodyNormal"], "Choose a map, lead-velocity or public-body frame.");
  const keys = Object.keys(inputs);
  if (frame.kind === "map" || frame.kind === "leadVelocity") {
    if (keys.length) reject("$.inputs", keys, [], "Remove unused body bindings.");
    if (frame.kind === "map") return frame.angleRad;
    if (lead.vx || lead.vy) return Math.atan2(lead.vy, lead.vx);
    reject("$.formation.frame", "stationary lead", "nonzero lead velocity", "Choose a map frame or establish lead velocity.");
  }
  const id = Object.hasOwn(inputs, frame.bodyInput) && inputs[frame.bodyInput];
  if (keys.length !== 1 || !id || !w.bodies.some(b => b.id === id) || S.Space.layer(lead) !== 0)
    reject("$.inputs", keys, frame.bodyInput, "Bind this frame to one public body and use a lead in layer 0.");
  const pose = S.bodyPose(w.bodies, id, w.time);
  if (lead.x === pose.x && lead.y === pose.y)
    reject("$.formation.frame", "at body centre", "nonzero radius", "Select another body or use a map frame.");
  return Math.atan2(lead.y - pose.y, lead.x - pose.x);
}

function planDetach(S, w, side, lowered, { shipId, formation, inputs = {}, variants = [], acceptedOmissions = [],
  draft = {}, boundaryRevision, draftRevision, source }, projected = w) {
  if ((lowered.rulesVersion ?? 20) > S.rulesFor(w).version)
    reject("$.pattern", lowered.rulesVersion, `rules v${S.rulesFor(w).version} compatible pattern`,
      "Use an older compatible revision or create a v21 match for expanded spectral writes.", "PATTERN_RULES");
  const lead = projected.ships.find(s => s.id === shipId && s.side === side && s.alive);
  if (!lead || !w.ships.some(s => s.id === shipId && s.side === side && s.alive))
    reject("$.shipId", shipId, "surviving own carrier", "Select a current own hull.");
  if (lead.docking || (draft.reconfigure || []).some(op => op.kind === "dock" && op.targetId === shipId))
    reject("$.shipId", shipId, "carrier not docking", "Complete or cancel incompatible docking first.", "PATTERN_CONFLICT");
  if (lead.patternSlot || w.patterns?.instances.some(row => row.leadId === shipId && row.slots.some(slot =>
    w.ships.some(s => s.id === slot.shipId && s.alive))))
    reject("$.shipId", shipId, "carrier without an active sortie", "Dock this carrier's current sortie before staging another.", "PATTERN_CONFLICT");
  const root = lowered.nodes.find(n => n.key === lowered.root);
  const selected = root.formations.find(f => f.key === (formation ?? root.defaultFormation));
  if (!selected?.slots.length) {
    const choices = root.formations.filter(f => f.slots.length).map(f => f.key);
    reject("$.formation", formation ?? root.defaultFormation, choices, choices.length ? "Select a formation with detachable slots." :
      "This kit has no detachable slots. Use it for assembly or choose a launchable pattern.");
  }
  const angle = frameAngle(S, w, lead, selected.frame, inputs);
  const roles = new Map(lowered.roles.map(role => [role.key, role]));
  const nodes = new Map(lowered.nodes.map(node => [node.key, node]));
  const overrides = new Map(variants.map(row => [row.path.join("/"), row]));
  if (overrides.size !== variants.length)
    reject("$.variants", variants, "one variant per path", "Remove the duplicate path override.");
  const rootRow = { node: root, role: roles.get(root.leadRole), formation: selected, path: [], angle, inputs, x: 0, y: 0, childId: shipId };
  function tree(parent) {
    return [...parent.formation.slots].sort((a,b) => byKey(a.member,b.member)).map(slot => {
      const member = parent.node.members.find(m => m.key === slot.member);
      const node = member.part.kind === "node" ? nodes.get(member.part.node) : null;
      const role = roles.get(node?.leadRole ?? member.part.role), path = [...parent.path, member.key];
      const key = path.join("/"), at = `$.slots.${key}`, variant = overrides.get(key);
      if (variant && !node) reject("$.variants", path, "selected node path", "Choose a node, not a terminal role.");
      overrides.delete(key);
      const formation = node?.formations.find(f => f.key === (variant?.formation ?? node.defaultFormation));
      if (node && !formation) reject("$.variants", variant, "saved formation", "Select a formation on this node.");
      if (!role.kit.some(k => k.kind === "drive"))
        reject(`${at}.kit`, "no drive", "station-capable kit", "Add a drive to this slot's role.");
      const { forwardKm, lateralKm } = slot, c = Math.cos(parent.angle), s = Math.sin(parent.angle);
      const offset = { x: c * forwardKm - s * lateralKm, y: s * forwardKm + c * lateralKm };
      const x = parent.x + offset.x, y = parent.y + offset.y, inputs = variant?.inputs || {};
      const row = { path, key, member, required: member.required, role, parent, node, formation, inputs, offset, x, y, forwardKm, lateralKm };
      if (formation) row.angle = frameAngle(S, w, { ...lead, x: lead.x + x, y: lead.y + y }, formation.frame, inputs);
      row.children = node ? tree(row) : [];
      return row;
    });
  }
  rootRow.children = tree(rootRow);
  if (overrides.size) reject("$.variants", [...overrides.keys()], "selected node paths", "Remove overrides for undeployed nodes.");

  const cargo = new Set(S.carriedRelics(w, lead).map(r => r.moduleId));
  const excluded = lead.inventory.filter(m => m.type === "capture" && (cargo.has(m.id) || m.captureState?.flight ||
    (draft.groups || []).some(g => g.shipIds?.includes(shipId) && g.moduleMissions?.[m.id])));
  const pool = new Map();
  for (const m of lead.inventory) if (m.hp > 0) {
    if (!pool.has(m.type)) pool.set(m.type, []);
    pool.get(m.type).push(m);
  }
  for (const list of pool.values())
    list.sort((a, b) => b.hp / b.maxHp - a.hp / a.maxHp || byKey(a.id, b.id));
  const claimed = new Set(), excludedIds = new Set(excluded.map(m => m.id));
  function claim(role, path, required, isLead = false) {
    const take = [];
    for (const { kind, count } of role.kit) {
      const available = (pool.get(kind) || []).filter(m => !claimed.has(m.id) && (isLead || !excludedIds.has(m.id)));
      // Capture hardware already locked aboard counts toward the lead's minimum.
      if (isLead && kind === "capture") available.sort((a, b) => +excludedIds.has(b.id) - +excludedIds.has(a.id));
      if (available.length < count) {
        if (!required) return null;
        reject(`${path}.kit.${kind}`, available.length, count,
          "Choose a fitting formation or stock this carrier. Loaded and committed capture modules cannot launch.");
      }
      take.push(...available.slice(0, count));
    }
    for (const m of take) claimed.add(m.id);
    return take;
  }
  claim(roles.get(root.leadRole), "$.lead", true, true);
  const used = new Set(projected.usedShipIds || projected.ships.map(s => s.id));
  for (const id of [...(draft.continue || []), ...(draft.hold || []).flatMap(h => typeof h === "string" ? [h] : h.shipIds || []),
    ...(draft.groups || []).flatMap(g => g.shipIds || [])]) used.add(id);
  const slots = [], { allocated: filled, vacant } = Formation.allocateSlots(rootRow.children,
    (row, tentative) => claim(row.role, `$.slots.${row.key}`, !tentative),
    kit => { for (const module of kit) claimed.delete(module.id); });
  const allocated = filled.map(({ row, kit }) => Object.assign(row, { kit }));
  const vacancies = vacant.map(row => ({ member: row.key, role: row.role.key, offset: row.offset, reason: "kit-shortfall" }));
  let next = 1;
  for (const row of allocated) {
    const { key, path, forwardKm, lateralKm, offset, role, kit, parent } = row;
    let childId;
    do { childId = `${side}-picket-${next++}`; } while (used.has(childId));
    used.add(childId);
    row.childId = childId;
    const acceleration = S.acceleration({ inventory: kit });
    const limit = S.RULES.maxSpeed, { approach, frame } = parent.formation, timeout = approach.timeoutSeconds;
    const stationFrame = boundFrame(frame, parent.inputs, parent.angle, timeout);
    const estimate = seconds => Formation.envelope(lead, { x: lead.x + lead.vx * seconds + offset.x,
      y: lead.y + lead.vy * seconds + offset.y, vx: lead.vx, vy: lead.vy }, seconds, acceleration, limit);
    const envelopeSeconds = Formation.search(estimate, timeout, acceleration > 0);
    slots.push({ member: key, path, parentId: parent.childId, role: role.key, childId, name: `${role.label} / ${key}`.slice(0, 60),
      moduleIds: kit.map(m => m.id), forwardKm, lateralKm, outwardHeading: Math.atan2(offset.y, offset.x),
      frame: stationFrame,
      flight: { mode: "station", shipId: parent.childId, offset, positionTolerance: approach.positionToleranceKm,
        velocityTolerance: approach.velocityToleranceKmS },
      acceleration, idealSeconds: 2 * Math.sqrt(Math.hypot(offset.x, offset.y) / acceleration),
      envelopeSeconds, envelopeAtTimeout: estimate(timeout) });
  }
  const omissions = vacancies.map(slot => slot.member);
  if (!slots.length) reject("$.formation", omissions, "at least one filled slot", "Stock the carrier or choose a smaller formation.");
  const moved = new Set(slots.flatMap(slot => slot.moduleIds)), remainder = lead.inventory.filter(m => !moved.has(m.id));
  const leadOrders = (draft.groups || []).filter(g => g.shipIds?.includes(shipId));
  for (const group of leadOrders) for (const id of Object.keys(group.moduleMissions || {}))
    if (moved.has(id)) reject("$.draft.groups.moduleMissions", id, "module remaining with the carrier",
      "Remove the conflicting carrier mission or choose another formation.", "PATTERN_CONFLICT");
  const hasLeadOrder = leadOrders.length || draft.continue?.includes(shipId) ||
    draft.hold?.some(row => row === shipId || row.shipIds?.includes(shipId));
  const directRoles = new Set(allocated.map(row => row.role.key));
  const definition = { format: lowered.format, title: lowered.title, source,
    roles: lowered.roles.filter(role => directRoles.has(role.key)) };
  const { grants, coordinators } = PatternLinks.pin(rootRow, allocated);
  const original = w.ships.find(h => h.id === shipId);
  const frame = boundFrame(selected.frame, inputs, angle, selected.approach.timeoutSeconds);
  const price = inventory => { const hull = { inventory }; return {
    mass: S.mass(hull), acceleration: S.acceleration(hull), liveModules: S.modules(hull),
  }; };
  return { shipId, formation: selected.key, source, definition, slots, omissions, vacancies, inputs, frameAngle: angle, frame,
    recall: root.recall,
    confirmed: isDeepStrictEqual([...acceptedOmissions].sort(byKey), omissions.slice().sort(byKey)),
    boundaryRevision, draftRevision, turn: w.turn,
    topologyRevision: original.groupTopologyRevision || 0, orderRevision: original.flightRevision || 0,
    authorityRevision: original.authorityRevision || 0,
    remainder: remainder.map(m => m.id), excludedCapture: [...excludedIds],
    leadBefore: price(lead.inventory), leadAfter: price(remainder),
    slowestSeconds: Math.max(...slots.map(slot => slot.idealSeconds)), forecastSeconds: selected.approach.timeoutSeconds,
    envelopeSeconds: slots.every(slot => slot.envelopeSeconds !== null) ? Math.max(...slots.map(slot => slot.envelopeSeconds)) : null,
    hasLeadOrder, grants, coordinators };
}

function boundFrame(frame, inputs, angle, timeout) {
  return { kind: frame.kind, timeout, ...(frame.kind === "map" ? { angleRad: angle } :
    frame.kind === "bodyNormal" ? { bodyId: inputs[frame.bodyInput] } : {}) };
}
function expand(draft, plan, w) {
  const pinned = w.patterns?.definitions.find(row =>
    row.side === plan.shipId[0] && isDeepStrictEqual(row.definition.source, plan.source) &&
    isDeepStrictEqual(row.definition, plan.definition));
  const roles = new Map(plan.definition.roles.map(role => [role.key, role]));
  return { ...draft,
    continue: [...(draft.continue || []), ...(plan.hasLeadOrder ? [] : [plan.shipId])],
    reconfigure: [...(draft.reconfigure || []), ...plan.slots.map(slot => ({
      kind: "separate", shipId: plan.shipId, childId: slot.childId, name: slot.name, moduleIds: slot.moduleIds,
    }))],
    groups: [...(draft.groups || []), ...plan.slots.map(slot => {
      const role = roles.get(slot.role);
      return { shipIds: [slot.childId], flight: slot.flight, systems: role.systems, captain: role.program };
    })],
    patternInstall: { leadId: plan.shipId, formation: plan.formation, omissions: plan.omissions, frame: plan.frame, recall: plan.recall,
      ...(pinned ? { defId: pinned.id } : { definition: plan.definition }),
      grants: plan.grants, coordinators: plan.coordinators,
      slots: plan.slots.map(({ childId, member, path, parentId, moduleIds, role, forwardKm, lateralKm, outwardHeading, frame, flight }) =>
        ({ shipId: childId, member, path, parentId, moduleIds, role, forwardKm, lateralKm, outwardHeading, frame, flight })) },
  };
}
module.exports = { planDetach, expand, reject };
