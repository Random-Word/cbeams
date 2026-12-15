(function () {
  "use strict";
  const categories = {
    "relic-extracted": [0, "Relic extracted."],
    "hull-lost": [1, "Hull lost."],
    "relic-captured": [2, "Relic secured aboard."],
    "damage": [3, "Damage report. Check hull status."],
    "under-fire": [4, "Under fire."],
    "engaging-target": [5, "Engaging target."],
    "captain-decision": [6, "Captain watch applied an order change."],
    "capture-coupling": [7, "Coupling in progress."],
    "capture-working": [8, "Excavation underway."],
    "new-contact": [9, "New contact delivered."],
  };
  const kinds = Object.freeze(Object.keys(categories));
  const aliases = {
    "relic-acquired": "relic-captured",
    "ship-destroyed": "hull-lost", "surface-impact": "hull-lost", "combat-destroyed": "hull-lost", "combat-kill": "hull-lost",
    "combat-damage": "damage", "combat-module-destroyed": "damage", "own-material-damage": "damage", "drive-burnout": "damage",
    "combat-light-received": "under-fire", "combat-hit": "under-fire", "combat-shield": "under-fire",
    "combat-fire": "engaging-target",
    "relic-coupling": "capture-coupling", "relic-excavation": "capture-working",
  };
  const fresh = c => (c.kind === "track" || c.kind === "bearing") && !c.stale && !c.mergedInto && !c.supersededBy;
  const direction = (c, ship) => c.kind === "track" && Number.isFinite(c.x) && Number.isFinite(c.y) ?
    Math.atan2(c.y - ship.y, c.x - ship.x) : c.bearing;
  const local = (c, ship) => (c.layer ?? 0) === (ship.layer ?? 0) &&
    (c.ownerId == null || c.ownerId === (ship.contactPictureOwnerId ?? ship.id) || c.ownerId === ship.id);
  const separation = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const sameContact = (prior, current) => prior.id === current.id || current.aliases?.includes(prior.id) ||
    current.mergedFrom?.includes(prior.id) || prior.aliases?.includes(current.id) ||
    current.aliases?.some(id => prior.aliases?.includes(id));
  const selector = row => ({ shipId: row.shipId, kind: row.kind, at: row.at,
    contactId: row.facts.targetId ?? null });
  const contactLabel = id => {
    const number = /^contact-.*?-(\d+(?:-\d+)*)$/i.exec(id)?.[1];
    return number ? `contact ${[...number.replaceAll("-", "")].map(d =>
      ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"][d]).join(" ")}` : null;
  };

  function collect(view, previous, reactionLabel, selectedContacts) {
    const report = view.turnReport, start = report?.startTime, end = report?.endTime;
    if (!Number.isFinite(start) || !(end > start) || end > view.time) return [];
    const own = new Map((previous?.own ?? []).map(ship => [ship.id, { old: ship }]));
    for (const ship of view.own) own.set(ship.id, { old: own.get(ship.id)?.old, ship });
    const perShip = new Map();
    const add = (shipId, kind, at, facts = {}, reaction) => {
      if (!own.has(shipId) || !Object.hasOwn(categories, kind) || at != null && !(at >= start && at <= end)) return;
      const byKind = perShip.get(shipId) ?? new Map(), existing = byKind.get(kind);
      if (!existing || at != null && (existing.at == null || at < existing.at) || reaction && !existing.reaction)
        byKind.set(kind, { kind, at: at ?? null, facts, reaction });
      perShip.set(shipId, byKind);
    };
    for (const items of [report.notices, view.events, view.rollout?.causes]) for (const event of items || []) {
      if (event.truthOnly || event.side && event.side !== view.side) continue;
      const type = event.type ?? event.reason, kind = aliases[type] ?? type;
      if (kind === "captain-decision" && !event.activity?.applied?.length) continue;
      add(event.shipId ?? event.targetId, kind, event.at ?? event.time,
        { ...(type === "combat-shield" && { shieldAbsorbed: true }),
          ...(type === "combat-fire" && event.contactId && { targetId: event.contactId }),
          ...(kind === "captain-decision" && { watchApplied: !!event.activity?.applied?.length,
            live: event.activity?.officer === "captain" }) },
        kind === "captain-decision" ? reactionLabel?.(event) : null);
    }
    for (const [id, row] of Object.entries(report.ships || {}))
      for (const [type, count] of Object.entries(row.counts || {}))
        if (count > 0 && type !== "captain-decision") add(id, aliases[type] ?? type, null);
    for (const [id, trace] of Object.entries(report.captainActivity || {}))
      for (const entry of trace.entries || []) if (entry.applied?.length)
        add(id, "captain-decision", entry.at, { watchApplied: true, live: entry.officer === "captain" },
          reactionLabel?.({ activity: entry, at: entry.at }));
    const result = [];
    for (const [id, { ship, old }] of own) {
      if (old?.alive && ship?.alive === false) add(id, "hull-lost", null);
      else if (ship && old && ship.hp < old.hp) add(id, "damage", null);
      const operation = ship?.extraction?.status;
      if (old && operation !== old.extraction?.status)
        add(id, { coupling: "capture-coupling", working: "capture-working" }[operation], null);
      for (const group of ship?.incomingBeams?.groups || [])
        if (group.lastAt > start) add(id, "under-fire", Math.max(start, group.firstAt ?? group.lastAt));
      const targets = ship?.fireControl?.startTime === start ? ship.fireControl.targets : null;
      const fired = targets?.filter(target => target.pulsesEmitted > 0)
        .sort((a, b) => (b.lastFireAt ?? 0) - (a.lastFireAt ?? 0))[0];
      if (fired) add(id, "engaging-target", fired.firstFireAt);
      const byKind = perShip.get(id);
      if (byKind?.has("engaging-target")) {
        const row = byKind.get("engaging-target");
        const targetId = fired?.contactId ?? row.facts.targetId;
        if (fired?.firstFireAt >= start && fired.firstFireAt <= end) row.at = fired.firstFireAt;
        if (targetId) Object.assign(row.facts, { targetId,
          targetLabel: (view.contacts || []).some(c => c.id === targetId && local(c, ship)) ? contactLabel(targetId) : null });
      }
      if (byKind?.has("under-fire")) {
        const row = byKind.get("under-fire");
        row.facts.shieldAbsorbed ||= (report.ships?.[id]?.counts?.["combat-shield"] ?? 0) > 0;
        row.facts.shieldsHolding = row.facts.shieldAbsorbed && !byKind.has("damage") && !byKind.has("hull-lost");
      }
      if (ship && ship.alive !== false && (!selectedContacts || selectedContacts.has(id))) {
        const layer = ship.layer ?? 0;
        const prior = (previous?.contacts || []).filter(c => fresh(c) && (c.layer ?? 0) === layer && local(c, old ?? ship));
        const delivered = (view.contacts || []).filter(c => fresh(c) && local(c, ship) &&
          (c.deliveredAt ?? c.receivedAt ?? c.epoch) > start && (c.deliveredAt ?? c.receivedAt ?? c.epoch) <= end &&
          (!selectedContacts || selectedContacts.get(id) === c.id) && !prior.some(p => sameContact(p, c)));
        const novel = delivered.find(c => {
          if (!prior.length) return true;
          const angle = direction(c, ship);
          return Number.isFinite(angle) && prior.every(p => separation(angle, direction(p, ship)) >= Math.PI / 3);
        });
        if (novel) add(id, "new-contact", novel.deliveredAt ?? novel.receivedAt ?? novel.epoch,
          { quiet: prior.length === 0, ranged: novel.kind === "track", targetId: novel.id, targetLabel: contactLabel(novel.id) });
      }
      for (const { kind, at, facts, reaction } of perShip.get(id)?.values() ?? []) {
        const [priority, fallback] = categories[kind];
        const spokenText = kind === "under-fire" && facts.shieldsHolding ? "Under fire, shields holding." :
          kind === "engaging-target" && facts.targetLabel ? `Engaging ${facts.targetLabel}.` :
          kind === "captain-decision" && reaction && !facts.live ? "Reflex triggered. Check standing orders." : fallback;
        result.push({ shipId: id, shipName: (ship ?? old).name ?? id, at, kind, priority, facts, reaction,
          line: reaction || spokenText, spokenText, live: facts.live === true });
      }
    }
    return result;
  }

  const priorityOrder = (a, b) => a.priority - b.priority || (a.at ?? Infinity) - (b.at ?? Infinity);
  function select(view, previous, memory = {}, reactionLabel) {
    const perShip = { ...memory.perShip }, selected = [], seen = new Set();
    let lastContactCalloutAt = memory.lastContactCalloutAt ?? -Infinity;
    const now = view.turnReport?.endTime;
    const candidates = collect(view, previous, reactionLabel).sort(priorityOrder);
    for (const row of candidates)
      if (row.kind === "damage" || row.kind === "hull-lost") delete perShip[row.shipId];
    for (const row of candidates) {
      if (seen.has(row.shipId)) continue;
      const prior = perShip[row.shipId] ?? {};
      if (row.kind === "under-fire" && now - (prior.lastUnderFireAt ?? -Infinity) < 120) continue;
      if (row.kind === "engaging-target" && now - (prior.lastEngagingAt ?? -Infinity) < 120 &&
          (!row.facts.targetId || row.facts.targetId === prior.lastEngagedTarget)) continue;
      if (row.kind === "new-contact" && (selected.some(r => r.kind === "new-contact") ||
          !row.facts.quiet && now - lastContactCalloutAt < 180)) continue;
      selected.push(row);
      seen.add(row.shipId);
      if (row.kind === "under-fire") perShip[row.shipId] = { ...prior, lastUnderFireAt: now };
      if (row.kind === "engaging-target")
        perShip[row.shipId] = { ...prior, lastEngagingAt: now, lastEngagedTarget: row.facts.targetId ?? prior.lastEngagedTarget };
      if (row.kind === "new-contact") lastContactCalloutAt = now;
      if (selected.length === 2) break;
    }
    return { reports: selected, memory: { perShip, lastContactCalloutAt } };
  }
  const api = { kinds, collect, select, priorityOrder, selector };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.CbeamsCaptainComms = api;
})();
