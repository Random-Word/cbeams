(function (root, factory) {
  const isNode = typeof module === "object" && module.exports;
  const api = factory(
    isNode ? require("./contact-targeting.js") : root.ContactTargeting,
    isNode ? require("./receiver-diagnostics.js") : root.CbeamsReceiverDiagnostics,
    isNode ? require("./spectral-law.js") : root.SpectralLaw,
    isNode ? require("./play-commands-core.js") : (root.CbeamsPlayCommandsCore || root.CbeamsPlayCommands),
    isNode ? require("./captain-schema.js") : root.CbeamsCaptainSchema,
    isNode ? require("./mission-ledger.cjs") : null,
    isNode ? require("./pattern-links.js") : null
  );
  if (isNode) module.exports = api;
  else root.CbeamsCaptainReflexes = api;
})(typeof globalThis === "object" ? globalThis : this, function (Targeting, ReceiverDiag, SpectralLawMod, PlayCommandsCoreMod, CaptainSchemaMod, MissionLedgerMod, PatternLinksMod) {
  "use strict";
  const copy = v => {
    if (v === null) return null;
    if (typeof v === "number") return Number.isFinite(v) ? v === 0 ? 0 : v : null;
    if (typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(x => x === undefined || typeof x === "symbol" || typeof x === "function" ? null : copy(x));
    const out = {};
    for (const k of Object.keys(v)) if (v[k] !== undefined && typeof v[k] !== "symbol" && typeof v[k] !== "function") out[k] = copy(v[k]);
    return out;
  };
  const deepEqual = (a, b) => {
    if (a === b) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    const arrA = Array.isArray(a);
    if (arrA !== Array.isArray(b)) return false;
    if (arrA) {
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
      return true;
    }
    const keysA = Object.keys(a), keysB = Object.keys(b);
    let countA = 0, countB = 0;
    for (let i = 0; i < keysA.length; i++) {
      const k = keysA[i];
      if (a[k] === undefined) continue;
      countA++;
      if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k])) return false;
    }
    for (let i = 0; i < keysB.length; i++) if (b[keysB[i]] !== undefined) countB++;
    return countA === countB;
  };
  const quoteText = s => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  const formatScalar = v => v === null ? "null" : v === undefined ? "undefined" : typeof v === "string" ? quoteText(v) :
    typeof v === "number" ? (Number.isFinite(v) ? String(v) : "null") : typeof v === "boolean" ? String(v) :
    Array.isArray(v) ? `[${v.map(formatScalar).join(",")}]` :
    `{${Object.keys(v).filter(k => v[k] !== undefined).map(k => `${quoteText(k)}:${formatScalar(v[k])}`).join(",")}}`;
  const utf8Len = s => {
    let n = 2;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c === 0x22 || c === 0x5c || c === 0x08 || c === 0x0c || c === 0x0a || c === 0x0d || c === 0x09) n += 2;
      else if (c < 0x20) n += 6;
      else if (c < 0x80) n += 1;
      else if (c < 0x800) n += 2;
      else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { n += 4; i++; } else n += 6;
      } else if (c >= 0xd800 && c <= 0xdfff) n += 6;
      else n += 3;
    }
    return n;
  };
  const byteSize = v => {
    if (v === null) return 4;
    const t = typeof v;
    if (t === "boolean") return v ? 4 : 5;
    if (t === "number") return Number.isFinite(v) ? String(v).length : 4;
    if (t === "string") return utf8Len(v);
    if (t !== "object") return 4;
    if (Array.isArray(v)) {
      let n = 2;
      for (let i = 0; i < v.length; i++) n += (i ? 1 : 0) + (v[i] === undefined ? 4 : byteSize(v[i]));
      return n;
    }
    let n = 2, first = true;
    for (const k of Object.keys(v)) {
      if (v[k] === undefined) continue;
      if (!first) n += 1;
      first = false;
      n += utf8Len(k) + 1 + byteSize(v[k]);
    }
    return n;
  };
  const finite = Number.isFinite;
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const round = n => finite(n) ? +n.toFixed(3) : null;
  const kinds = { laneClearance: "fire-lane-blocked", launch: "protected-threat", ranging: "bearing-threat",
    payloadDefense: "payload-threat", steadyShield: "threat-bearing", protectedTerminal: "terminal-protection",
    fireQuality: "fire-quality", coldHunter: "isolated-shot", pickupEscape: "cargo-acquired" };
  // Timed cues hold their writes, re-plan at expiry and restore exact prior settings when quiet.
  const cueKinds = ["ranging", "payloadDefense", "steadyShield", "protectedTerminal", "fireQuality"];
  const spectralLaw = () => SpectralLawMod || globalThis.SpectralLaw || null;
  const commands = () => PlayCommandsCoreMod || globalThis.CbeamsPlayCommandsCore || globalThis.CbeamsPlayCommands || null;
  const captainSchema = () => CaptainSchemaMod || globalThis.CbeamsCaptainSchema || null;
  const ledger = () => MissionLedgerMod;
  const activeFlight = (ship, purpose, id) => ship.flightLayers && ledger()?.flightResponse(ship, purpose, id);
  const activeCue = (ship, id) => {
    const expiry = ledger()?.responseExpiry(ship, id);
    if (expiry?.kind === "cue") return expiry;
    const state = ship.captain?.responseState?.find(row => row.id === id)?.runtime;
    if (state?.cueEndsAt !== undefined) return { kind: "cue", at: state.cueEndsAt, threat: state.threat };
  };
  const kind = r => Object.keys(kinds).find(k => r?.[k]);
  function validate(r, path = "response") {
    const key = kind(r), c = r[key];
    if (!key) return;
    const fail = (field, message) => { throw Object.assign(new Error(message),
      { code: "CAPTAIN_PROGRAM", field: `${path}.${field}` }); };
    const fields = {
      laneClearance: ["power", "maxSeconds", "cooldown", "maxCount", "allowFlightChange"],
      launch: ["protectedIds", "point", "rangeKm", "maxAgeSeconds", "horizon", "fuseRadius", "fuseMaxSigma", "fuseMaxAge", "arm", "armRange", "cooldown", "maxCount", "allowFlightChange"],
      ranging: ["duration", "duty", "width", "active", "cooldown", "maxCount", "reacquire", "maxWidth", "groupIds", "reacquireOnly"],
      payloadDefense: ["band", "requireBands", "minConfidence", "rangeKm", "maxAgeSeconds", "minClosingKmS", "ttcaSeconds", "missKm",
        "laser", "shield", "evade", "power", "evadeSeconds", "duration", "cooldown", "maxCount", "allowFlightChange", "urgentThreatFallback", "uncertaintySigma", "weakPayloadFallback", "return"],
      steadyShield: ["maxAgeSeconds", "rangeKm", "duration", "cooldown", "maxCount", "posture", "facingOnly"],
      pickupEscape: ["heading", "allowFlightChange", "maxCount"],
      protectedTerminal: ["width", "concealBands", "maxAgeSeconds", "power", "evadeSeconds", "cooldown", "maxCount", "allowFlightChange"],
      fireQuality: ["moduleIds", "contactIds", "probabilityFloor", "belowSeconds", "maxGapSeconds", "maxAgeSeconds",
        "actions", "sensorModuleIds", "width", "lateral", "allyIds", "duration", "cooldown", "maxCount"],
      coldHunter: ["moduleIds", "sensorModuleIds", "contactIds", "isolationKm", "maxSigmaKm", "rangeKm",
        "minClosingKmS", "maxAgeSeconds", "allowSingleContact", "cooldown", "maxCount"],
    }[key];
    if (r.when !== kinds[key] || Object.keys(kinds).filter(k => r[k]).length !== 1 ||
        !c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).some(k => !fields.includes(k)) ||
        !r.orders || Object.keys(r.orders).length || r.evasion || r.escape || r.cover || r.revert || r.rearm)
      fail(key, `${key} requires when:'${kinds[key]}', empty orders and no other dynamic response/revert/rearm.`);
    const { reflexNumbers, lateralNumbers, fitsNumber, preparedResponse } = commands();
    const { required } = preparedResponse.properties[key];
    if (key === "pickupEscape") {
      if (c.heading !== undefined && !finite(c.heading)) fail("pickupEscape.heading", "Use finite world radians.");
      if (typeof c.allowFlightChange !== "boolean" || c.maxCount !== 1)
        fail("pickupEscape", "Supply boolean allowFlightChange and maxCount:1 (per pickup).");
      return;
    }
    for (const [field, limit] of Object.entries(reflexNumbers[key])) {
      if (c[field] === undefined && !required.includes(field) || key === "ranging" && field === "maxCount" && c[field] === null) continue;
      if (!fitsNumber(c[field], limit))
        fail(`${key}.${field}`, `Use ${limit.type === "integer" ? "an integer in " : ""}${limit.minimum}–${limit.maximum}.`);
    }
    if (!["ranging", "steadyShield", "fireQuality", "coldHunter"].includes(key) && typeof c.allowFlightChange !== "boolean") fail(`${key}.allowFlightChange`, "Explicit flight permission is required.");
    if (key === "fireQuality" || key === "coldHunter") {
      const ids = (field, required = false) => {
        const values = c[field];
        if (values === undefined && !required) return;
        if (!Array.isArray(values) || !values.length || values.length > 64 || new Set(values).size !== values.length ||
            values.some(id => typeof id !== "string" || !id || id.length > 100))
          fail(`${key}.${field}`, "Name 1–64 distinct IDs.");
      };
      ids("moduleIds", true); ids("sensorModuleIds"); ids("contactIds");
      if (key === "coldHunter") {
        if (typeof c.allowSingleContact !== "boolean") fail("coldHunter.allowSingleContact", "Author whether a single delivered contact may qualify; it is not proof of isolation.");
      } else {
        if (!Array.isArray(c.actions) || !c.actions.length || c.actions.length > 6 ||
            new Set(c.actions).size !== c.actions.length ||
            c.actions.some(a => !["range", "face", "lateral", "next-target", "hold-fire", "ally-fix"].includes(a)))
          fail("fireQuality.actions", "Author 1–6 ordered actions: range, face, lateral, next-target, hold-fire, ally-fix.");
        if (c.actions.includes("range")) ids("sensorModuleIds", true);
        if (c.actions.includes("ally-fix")) ids("allyIds", true);
        if (c.actions.includes("lateral")) {
          const b = c.lateral;
          if (!b || Object.keys(b).some(k => !["side", "power", "seconds", "maxDisplacementKm"].includes(k)) ||
              ![-1, 1].includes(b.side) || Object.entries(lateralNumbers).some(([field, limit]) => !fitsNumber(b[field], limit)))
            fail("fireQuality.lateral", "Author side:-1|1, power:.01–1, seconds:1–10 and maxDisplacementKm:(0,100]. Capture never departs.");
        } else if (c.lateral !== undefined) fail("fireQuality.lateral", "lateral requires the lateral action.");
      }
    }
    if (key === "launch") {
      if (!Array.isArray(c.protectedIds) || c.protectedIds.length > 16 ||
          c.protectedIds.some(id => typeof id !== "string" || !id || id.length > 100) ||
          !c.protectedIds.length && !c.point) fail("launch.protectedIds", "Name 1–16 own hull IDs, or a protected point.");
      if (c.point && (!["x", "y", "vx", "vy"].every(k => finite(c.point[k])) ||
          ![0, 1, 2].includes(c.point.layer) || Object.keys(c.point).some(k => !["x", "y", "vx", "vy", "layer"].includes(k))))
        fail("launch.point", "Use a public/commander point {x,y,vx,vy,layer}.");
      if (c.fuseRadius !== undefined && c.fuseMaxSigma !== undefined)
        fail("launch.fuseMaxSigma", "fuseRadius replaces the predictive fuse; use one of them.");
      if (c.fuseRadius !== undefined && c.fuseMaxAge !== undefined)
        fail("launch.fuseMaxAge", "fuseRadius replaces the predictive fuse; use one of them.");
      if (c.arm !== undefined && !["terminal", "immediate"].includes(c.arm))
        fail("launch.arm", "Use terminal or immediate.");
    }
    if (key === "payloadDefense") {
      const bands = spectralLaw()?.BANDS || ["warhead"];
      if (c.band !== "any" && !bands.includes(c.band)) fail("payloadDefense.band", `Use any or a band: ${bands.join(", ")}.`);
      if (c.requireBands !== undefined && (!Array.isArray(c.requireBands) || !c.requireBands.length || c.requireBands.length > 3 ||
          new Set(c.requireBands).size !== c.requireBands.length || c.requireBands.some(b => !bands.includes(b) || b === c.band)))
        fail("payloadDefense.requireBands", "Require 1–3 additional distinct spectral bands.");
      if (c.weakPayloadFallback !== undefined && typeof c.weakPayloadFallback !== "boolean")
        fail("payloadDefense.weakPayloadFallback", "Use a boolean; true explicitly permits the bounded weak-warhead CPA gate.");
      if (c.weakPayloadFallback === true && c.band !== "warhead")
        fail("payloadDefense.weakPayloadFallback", "The weak-warhead CPA fallback requires band:'warhead'; remove it for other primary bands.");
      for (const flag of ["laser", "shield", "evade", "urgentThreatFallback"]) if (typeof c[flag] !== "boolean")
        fail(`payloadDefense.${flag}`, "Use a boolean.");
      if (!c.laser && !c.shield && !c.evade) fail("payloadDefense", "Enable at least one of laser, shield or evade.");
      if (c.evade && !c.allowFlightChange) fail("payloadDefense.allowFlightChange", "evade:true needs allowFlightChange:true.");
      if (c.return !== undefined) {
        const problem = captainSchema().returnProblem(c.return);
        if (problem) fail("payloadDefense.return", problem);
        if (!c.evade) fail("payloadDefense.return", "return requires evade:true; without it capture never departs.");
      }
    }
    if (key === "protectedTerminal") {
      const bands = spectralLaw()?.BANDS || [];
      const max = 7;
      if (!Array.isArray(c.concealBands) || !c.concealBands.length || c.concealBands.length > max ||
          new Set(c.concealBands).size !== c.concealBands.length || c.concealBands.some(b => !bands.slice(0, 7).includes(b)))
        fail("protectedTerminal.concealBands", `Choose 1–${max} distinct module bands (no projection).`);
    }
    if (key === "ranging") {
      if (c.groupIds !== undefined && (!Array.isArray(c.groupIds) || !c.groupIds.length || c.groupIds.length > 64 ||
          new Set(c.groupIds).size !== c.groupIds.length || c.groupIds.some(id => typeof id !== "string" || !id || id.length > 100)))
        fail("ranging.groupIds", "Name 1–64 distinct own sensor group IDs; omitted means any eligible group.");
      if (c.maxWidth !== undefined && c.maxWidth < c.width) fail("ranging.maxWidth", "Use a maximum at least as wide as width.");
      if (c.reacquire !== undefined && typeof c.reacquire !== "boolean") fail("ranging.reacquire", "Use a boolean.");
      if (c.reacquireOnly !== undefined && typeof c.reacquireOnly !== "boolean") fail("ranging.reacquireOnly", "Use a boolean.");
      if (typeof c.active !== "boolean") fail("ranging.active", "Use a boolean.");
    }
    if (key === "steadyShield" && c.posture !== undefined && !["steady", "laser-sync"].includes(c.posture))
      fail("steadyShield.posture", "Choose steady or laser-sync.");
    if (key === "steadyShield" && c.facingOnly !== undefined && typeof c.facingOnly !== "boolean")
      fail("steadyShield.facingOnly", "Use a boolean.");
  }
  function pose(c, time) {
    const dt = time - c.epoch;
    return { ...c, x: c.x + (c.vx || 0) * dt, y: c.y + (c.vy || 0) * dt };
  }
  function trackGate(c, packet, age) {
    const observed = c.measurementEpoch ?? c.measurement?.epoch ?? c.provenance?.observedAt ?? c.epoch;
    const gates = [
      ["ranged-track", c.kind === "track", c.kind, "track"],
      ["track-support", c.observations >= 2, c.observations ?? null, 2],
      ["same-layer", c.layer === packet.own.layer, c.layer, packet.own.layer],
      ["finite-ranged-state", [c.x, c.y, c.vx, c.vy, c.epoch, observed].every(finite), null, "finite x,y,vx,vy,epoch,measurementEpoch"],
      ["delivered-evidence", !(c.deliveredAt > packet.time) && packet.time >= c.epoch && packet.time >= observed,
        c.deliveredAt ?? null, packet.time],
      ["measurement-age", packet.time - observed <= age, round(packet.time - observed), age],
    ];
    const index = gates.findIndex(g => !g[1]), gate = gates[index];
    return gate ? { condition: gate[0], actual: gate[2], threshold: gate[3], depth: index } : null;
  }
  function tracks(packet, age = 30) {
    return (packet.contacts || []).filter(c => !trackGate(c, packet, age)).map(c => pose(c, packet.time))
      .sort((a, b) => Math.hypot(a.x - packet.own.x, a.y - packet.own.y) -
        Math.hypot(b.x - packet.own.x, b.y - packet.own.y) || String(a.id).localeCompare(String(b.id)));
  }
  function beam(packet) {
    return (packet.own.incomingBeams?.groups || []).filter(g => finite(g.bearing) &&
      packet.time >= g.lastAt && packet.time - g.lastAt <= 30).sort((a, b) => b.lastAt - a.lastAt)[0];
  }
  function capturing(own) {
    const flight = own.flight?.mode === "sequence" ?
      own.flight.legs?.[own.flightProgress?.index || 0] : own.flight;
    return flight?.mode === "capture" ||
      ["excavating", "coupling", "capturing"].includes(own.captureTarget?.status) ||
      (own.inventory || []).some(m => m.hp > 0 && m.type === "capture" &&
        m.captureState?.extraction && !m.captureState.extraction.complete) ||
      (own.captainClocks?.capture || own.captain?.clocks?.capture || []).some(x => x.active && !x.complete) ||
      !!own.extraction && !own.extraction.complete;
  }
  function lane(r, packet) {
    const c = r.laneClearance, own = packet.own;
    for (const target of tracks(packet)) {
      const fc = target.fireControl;
      for (const battery of fc?.batteries || []) {
        const obstruction = battery.friendlyObstruction;
        if (!obstruction || battery.eligible || !battery.reasons?.length ||
            battery.reasons.some(reason => reason !== "friendly-beam-obstruction" &&
              !(reason === "target-occluded" && battery.blocker?.id === obstruction.blocker?.id &&
                ["friendly-hull", "friendly-navigation"].includes(battery.blocker.kind)))) continue;
        const id = obstruction.blocker?.id, relation = obstruction.relation;
        if (!id || obstruction.blocker.kind !== "friendly-hull" || !finite(relation?.suggestedSeparationKm)) continue;
        const at = relation.at ?? fc.evaluatedAt;
        if (!finite(at) || packet.time < at || packet.time - at > 5) continue;
        const value = { blocker: id, contact: target.id, clearanceKm: round(relation.clearanceKm) };
        const base = { met: true, value, threshold: { requiredKm: round(relation.requiredClearanceKm) } };
        if (capturing(own)) return { ...base, reason: "capturing-lane-held", recovery: `Keep capture; authorise the other hull (${id}) to clear its own lane, or change the firing line at the next boundary.` };
        if (!c.allowFlightChange) return { ...base, reason: "flight-not-authorised" };
        const acceleration = own.acceleration * c.power;
        if (!(acceleration > 0)) return { ...base, reason: "no-rated-drive" };
        const range = Math.hypot(target.x - own.x, target.y - own.y);
        const leverage = 1 - relation.alongKm / range;
        if (!(leverage > 0)) return { ...base, reason: "lane-geometry-unavailable" };
        const displacement = Math.max(relation.suggestedSeparationKm,
          relation.requiredClearanceKm + Math.abs(relation.clearanceKm) + 1) / leverage;
        const seconds = Math.sqrt(2 * displacement / acceleration);
        if (seconds > c.maxSeconds) return { ...base, reason: "lane-exceeds-burn-budget",
          requiredSeconds: round(seconds), limitSeconds: c.maxSeconds };
        // A canonical axis keeps opposite ID ranks on opposite sides even if their aim headings differ by π.
        let heading = Math.atan2(target.y - own.y, target.x - own.x);
        if (Math.cos(heading) < 0 || Math.abs(Math.cos(heading)) < 1e-12 && Math.sin(heading) < 0) heading += Math.PI;
        const side = String(own.id).localeCompare(String(id)) < 0 ? -1 : 1;
        return { ...base, duration: Math.max(1, seconds), temporaryFlight: true, orders: { flight: {
          mode: "burn", heading: wrap(heading + side * Math.PI / 2), power: c.power, duration: Math.max(1, seconds) } } };
      }
    }
    return { met: false, value: "no-eligible-blocked-battery", threshold: "friendly-only-obstruction" };
  }
  function launch(r, packet) {
    const c = r.launch, own = packet.own, fresh = tracks(packet, c.maxAgeSeconds);
    const protectedHulls = c.protectedIds.flatMap(id => {
      if (id === own.id) return [{ ...own, epoch: packet.time, threat: {
        lastBeamAt: beam(packet)?.lastAt, lastDamageAt: packet.lastDamageAt } }];
      return (packet.intelligence?.friendly || []).filter(f => f.id === id && packet.time >= f.epoch &&
        packet.time - f.epoch <= c.maxAgeSeconds).map(f => pose(f, packet.time));
    }).filter(p => p.layer === own.layer);
    const points = [...protectedHulls, ...(c.point && c.point.layer === own.layer ? [c.point] : [])];
    const threatened = protectedHulls.find(p => [p.threat?.lastBeamAt, p.threat?.lastDamageAt]
      .some(at => finite(at) && packet.time >= at && packet.time - at <= c.maxAgeSeconds));
    const near = fresh.filter(t => points.some(p => Math.hypot(t.x - p.x, t.y - p.y) <= c.rangeKm));
    const target = near[0] || (threatened ? fresh[0] : null);
    const failures = (packet.contacts || []).map(t => trackGate(t, packet, c.maxAgeSeconds)).filter(Boolean)
      .sort((a, b) => b.depth - a.depth);
    const failure = failures[0] || { condition: "ranged-track", actual: 0, threshold: ">=1 delivered track" };
    const fixAges = (packet.intelligence?.friendly || []).filter(p => c.protectedIds.includes(p.id) &&
      p.layer === own.layer && finite(p.epoch)).map(p => packet.time - p.epoch).filter(n => n >= 0);
    const predicate = !points.length ? { condition: "protected-fix-age",
      actual: fixAges.length ? round(Math.min(...fixAges)) : null, threshold: c.maxAgeSeconds } :
      !fresh.length ? { condition: failure.condition, actual: failure.actual, threshold: failure.threshold } :
        !threatened && !near.length ? { condition: "protected-threat-range", actual: round(Math.min(...fresh.flatMap(t =>
          points.map(p => Math.hypot(t.x - p.x, t.y - p.y))))), threshold: c.rangeKm } :
          { condition: "launch-ready", actual: 1, threshold: 1, met: true };
    const base = { met: !!threatened || near.length > 0, predicate,
      value: threatened ? `received-fire/damage:${threatened.id}` : near[0] ? `track:${near[0].id}` : "no-delivered-protected-threat",
      threshold: { rangeKm: c.rangeKm, ageSeconds: c.maxAgeSeconds } };
    if (!base.met) return base;
    if (!own.inventory?.some(m => m.type === "warhead" && m.hp > 0) || !(own.acceleration > 0))
      return { ...base, reason: "no-live-payload-drive" };
    if (!target) return { ...base, reason: "waiting-ranged-enemy-track",
      recovery: "Retain flight; await a receiver-local enemy ranged track. An incident bearing alone cannot designate a strike." };
    if (!c.allowFlightChange) return { ...base, reason: "flight-not-authorised" };
    if (capturing(own)) return { ...base, reason: "capturing-lane-held" };
    return { ...base, orders: { flight: { mode: "strike", contactId: target.id, horizon: c.horizon,
      arm: c.arm ?? "immediate",
      ...(c.armRange === undefined ? {} : { armRange: c.armRange }),
      ...(c.fuseRadius === undefined ? {} : { fuseRadius: c.fuseRadius }),
      ...(c.fuseMaxSigma === undefined ? {} : { fuseMaxSigma: c.fuseMaxSigma }),
      ...(c.fuseMaxAge === undefined ? {} : { fuseMaxAge: c.fuseMaxAge }) } } };
  }
  function cueDirection(own, contact, time, observedAt) {
    return ReceiverDiag.cueDirection(own, contact, time, observedAt);
  }
  function complementarySearch(selected, groups, patch, maxWidth, slots) {
    const turn = 2 * Math.PI, intervals = [];
    for (const g of groups.filter(g => g !== selected && g.mode === "fixed" &&
        g.active === true && g.schedule?.duty !== 0 && finite(g.heading) && finite(g.width))) {
      const width = Math.min(turn, Math.max(0, g.width)), start = ((g.heading - width / 2) % turn + turn) % turn;
      if (start + width <= turn) intervals.push([start, start + width]);
      else intervals.push([start, turn], [0, start + width - turn]);
    }
    intervals.sort((a, b) => a[0] - b[0]);
    const gaps = [];
    let through = 0;
    for (const [start, end] of intervals) { if (start > through) gaps.push([through, start]); through = Math.max(through, end); }
    if (through < turn) gaps.push([through, turn]);
    const uncovered = gaps.reduce((n, [a, b]) => n + b - a, 0), sectors = [];
    if (!uncovered) sectors.push({ heading: patch.heading, width: Math.min(patch.width, maxWidth) });
    for (let i = 0; i < slots && gaps.length; i++) {
      gaps.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]) || a[0] - b[0]);
      const gap = gaps[0], width = Math.min(maxWidth, Math.max(.05,
        (gap[1] - gap[0]) / Math.max(1, Math.ceil((slots - i) / gaps.length))));
      sectors.push({ heading: wrap(gap[0] + width / 2), width });
      gap[0] += width;
      if (gap[1] - gap[0] < 1e-8) gaps.shift();
    }
    const assigned = sectors.reduce((n, s) => n + s.width, 0), remaining = gaps.reduce((n, [a, b]) => n + b - a, 0);
    return { sectors, coverage: { uncoveredRadians: round(uncovered),
      assignedRadians: round(uncovered ? assigned : 0), remainingUncoveredRadians: round(remaining),
      minimumWindowOverlapRadians: round(uncovered ? Math.max(0, assigned - uncovered + remaining) : assigned),
      scope: "Current configured active fixed sectors only; auto/track/unknown windows are not proof of coverage. Angular coverage is not a detection guarantee.",
      ...(uncovered ? {} : { reason: "fixed-search-envelope-already-covered; narrow precision assistance" }) } };
  }
  function acquisition(packet) {
    if (!(packet.contacts || []).some(c => finite(c.measuredNoise) && c.measuredNoise > 1)) return null;
    if (!ReceiverDiag?.receiverNoiseDiagnostic) return null;
    const d = ReceiverDiag.receiverNoiseDiagnostic(ReceiverDiag.captainNoiseView(packet), packet.own);
    if (!d) return null;
    return { status: d.status !== "no-live-sensor" && d.rangedLaserSolution === "blocked-no-fresh-qualified-range" ? "jam-blocked" : d.status,
      noiseMultiple: d.noiseMultiple, observedAt: d.observedAt, ageSeconds: d.ageSeconds,
      burnThrough: d.ranging ? { referenceKm: d.ranging.burnThroughKm,
        targetWithinReference: d.ranging.targetWithinReference, basis: d.ranging.basis } : null,
      homeOnJam: d.sources, recovery: d.recovery };
  }
  function ranging(r, packet) {
    const c = r.ranging, noise = acquisition(packet), incident = beam(packet);
    const jam = noise?.homeOnJam[0];
    const b = incident || (jam ? { bearing: jam.bearingRad, bearingSigma: jam.sigmaRad } : null);
    const ranged = b && tracks(packet).some(t =>
      Math.abs(wrap(Math.atan2(t.y - packet.own.y, t.x - packet.own.x) - b.bearing)) <= Math.max(.1, 3 * (b.bearingSigma || 0)));
    const base = { met: !!b && !ranged, value: b ? { bearing: round(b.bearing), ranged: !!ranged,
      ...(jam && !incident ? { source: "delivered-home-on-jam", contactId: jam.localId, rangeKm: null } : {}) } : "no-fresh-incident-bearing",
      ...(noise ? { acquisition: noise } : {}), threshold: "fresh-bearing-without-range" };
    const own = packet.own, sensor = own.systems?.sensor || {};
    const sensors = (own.inventory || []).filter(m => m.hp > 0 && m.type === "sensor" && !m.payloadId);
    const groups = sensor.groups?.length ? copy(sensor.groups) : null;
    const scopedIds = c.groupIds ? new Set((groups || [{ id: "sensor-all", moduleIds: sensors.map(m => m.id) }])
      .filter(g => c.groupIds.includes(g.id)).flatMap(g => g.moduleIds)) : null;
    if (scopedIds && !scopedIds.size) return { ...base, reason: "authorized-sensor-group-unavailable",
      recovery: "Inspect this hull's sensor groups and explicitly re-author groupIds after regroup." };
    const ids = sensors.filter(m => !scopedIds || scopedIds.has(m.id)).map(m => m.id).sort();
    const liveGroups = groups?.filter(g => g.moduleIds?.some(id => ids.includes(id))) || [];
    const focused = (groups ? liveGroups : [sensor]).filter(g => g.mode === "track" && g.targetId &&
      !packet.bodies?.some(b => b.id === g.targetId) && !packet.intelligence?.friendly?.some(f => f.id === g.targetId));
    const resolve = id => Targeting.resolve(own, id, packet.contacts || [], packet.time);
    const maxWidth = commands().normalizeArcWidth(c.maxWidth ?? 2 * Math.PI);
    let recovery = null;
    if (c.reacquire !== false) for (const group of focused) {
      const target = resolve(group.targetId);
      if (target && Number.isInteger(target.layer) && target.layer !== own.layer) continue;
      const observed = target?.measurementEpoch ?? target?.measurement?.epoch ?? target?.provenance?.observedAt ?? target?.epoch;
      const delivered = target && !(target.deliveredAt > packet.time) && finite(observed) && packet.time >= observed &&
        !(target.epoch > packet.time);
      const direction = delivered ? cueDirection(own, target, packet.time) : null;
      const width = group.width ?? 2 * Math.PI, stale = !delivered || packet.time - observed > 30;
      if (c.reacquireOnly && width >= Math.PI - 1e-9) continue;
      if (!stale && direction?.sigma !== null && direction && direction.sigma <= width / 2 + 1e-9) continue;
      const required = stale || !direction || direction.sigma === null ? 2 * Math.PI : 2 * direction.sigma;
      const search = required > maxWidth + 1e-9 || stale || !direction || direction.sigma === null;
      recovery = { group, heading: search ? group.heading ?? 0 : direction.bearing,
        width: search ? maxWidth : Math.max(c.width, required), cue: group.targetId,
        reason: stale ? "stale-cue-search" : search ? "uncertain-cue-search" : "aperture-reacquisition",
        requiredWidth: required, maxWidth, search };
      break;
    }
    if (c.reacquireOnly && !recovery) return { met: false, value: "no-stale-narrow-cue", threshold: "stale or uncertain narrow track" };
    if (recovery) Object.assign(base, { met: true, value: {
      cue: recovery.cue, reason: recovery.reason, requiredWidth: round(recovery.requiredWidth),
      width: round(recovery.width), maxWidth: round(recovery.maxWidth), detectionGuaranteed: false },
      threshold: "delivered cue exceeds aperture coverage; bounded reacquisition" });
    if (!base.met) return noise?.status === "jam-blocked" ? { ...base, reason: "jam-blocked",
      value: noise, recovery: noise.recovery } : base;
    if (!ids.length || groups && !liveGroups.length) return { ...base, reason: "no-live-sensor" };
    const patch = { mode: "fixed", heading: recovery?.heading ?? b.bearing, width: recovery?.width ?? c.width, targetId: null,
      ...(!c.reacquireOnly ? { active: c.active, schedule: { period: 2, duty: c.duty, phase: packet.time % 2 } } : {}) };
    if (recovery) patch.focusWidth = Math.min(Math.PI, patch.width);
    // Prefer the existing ranging group, leaving independent search groups unchanged.
    const selected = recovery?.group || (groups ? liveGroups.sort((a, b) => Number(b.mode === "track") - Number(a.mode === "track") ||
      Number(a.mode === "auto") - Number(b.mode === "auto") || a.id.localeCompare(b.id))[0] :
      { ...sensor, id: "sensor-all", moduleIds: own.inventory.filter(m => m.type === "sensor").map(m => m.id) });
    if (!selected) return { ...base, reason: "no-installed-sensor-group" };
    const merged = commands().mergeMission(selected, patch);
    if (merged.focusWidth !== selected.focusWidth) patch.focusWidth = merged.focusWidth;
    if (recovery?.search) {
      const modules = (selected.moduleIds || ids).filter(id => ids.includes(id)).sort();
      const search = complementarySearch(selected, liveGroups, { ...patch, width: c.width }, maxWidth,
        Math.min(4, modules.length));
      const buckets = search.sectors.map(() => []);
      modules.forEach((id, i) => buckets[i % buckets.length].push(id));
      const used = new Set((groups || []).filter(g => g.id !== selected.id).map(g => g.id));
      // Replacements must account for installed banks, including those that cannot emit.
      buckets[0].push(...(selected.moduleIds || []).filter(id => !ids.includes(id)));
      const replacements = search.sectors.map((sector, i) => {
        const baseId = search.sectors.length === 1 ? selected.id || "sensor-all" : `${selected.id || "sensor-all"}-reacquire-${i + 1}`;
        let id = baseId, n = 1;
        while (used.has(id)) id = `${baseId}-${n++}`;
        used.add(id);
        return { ...selected, ...patch, ...sector, id, policy: selected.policy || "coverage",
          name: search.sectors.length === 1 && selected.name ? selected.name : `Reacquisition ${i + 1}`,
          moduleIds: buckets[i], focusWidth: Math.min(Math.PI, sector.width) };
      });
      base.value = { ...base.value, search: { ...search.coverage, groups: replacements.map(g => ({
        id: g.id, moduleIds: g.moduleIds, heading: round(g.heading), width: round(g.width) })),
        durationSeconds: c.duration, restores: "exact prior fields still owned by this response" } };
      if (!groups && replacements.length === 1)
        return { ...base, duration: c.duration, cue: true, orders: { systems: { sensor: {
          ...patch, heading: replacements[0].heading, width: replacements[0].width, focusWidth: replacements[0].focusWidth } } } };
      const updated = groups ? groups.flatMap(g => g.id === selected.id ? replacements : [g]) : replacements;
      return { ...base, duration: c.duration, cue: true, orders: { systems: { sensor: { groups: updated } } } };
    }
    if (!groups) return { ...base, duration: c.duration, cue: true, orders: { systems: { sensor: patch } } };
    Object.assign(selected, patch);
    return { ...base, duration: c.duration, cue: true, orders: { systems: { sensor: { groups } } } };
  }
  // Constant-velocity closest approach of fresh delivered enemy ranged tracks to this hull, filtered by
  // receiver-local band evidence (unless band:'any'). Size/signature is not delivered evidence, so it is not used.
  function payloadThreats(packet, c, diagnostics) {
    const Law = spectralLaw(), own = packet.own;
    const rejected = (t, condition, actual, threshold) => {
      if (diagnostics) {
        if (diagnostics.length < 8) diagnostics.push({ contactId: t.id, condition, actual, threshold, met: false });
        else diagnostics.omitted = (diagnostics.omitted || 0) + 1;
      }
      return [];
    };
    if (diagnostics) for (const t of packet.contacts || []) {
      const gate = trackGate(t, packet, c.maxAgeSeconds);
      if (gate)
        rejected(t, gate.condition, gate.actual, gate.threshold);
    }
    return tracks(packet, c.maxAgeSeconds).flatMap(t => {
      let confidence = null, weak = false;
      const evidence = {};
      for (const band of [...(c.band !== "any" ? [c.band] : []), ...(c.requireBands || [])]) {
        const e = Law ? Law.bandEvidence(t.bands, band, packet.time) : { confidence: 0, epoch: null };
        const fallback = c.weakPayloadFallback === true && band === "warhead" && band === c.band && e.confidence >= .1;
        if (!(e.confidence >= c.minConfidence) && !fallback || !finite(e.epoch) || packet.time < e.epoch ||
            packet.time - e.epoch > c.maxAgeSeconds)
          return rejected(t, "payload-band-gate", { band, confidence: e.confidence, epoch: e.epoch },
            { minConfidence: c.minConfidence, maxAgeSeconds: c.maxAgeSeconds });
        weak ||= e.confidence < c.minConfidence;
        evidence[band] = { confidence: round(e.confidence), epoch: e.epoch };
        if (band === c.band) confidence = round(e.confidence);
      }
      const dx = t.x - own.x, dy = t.y - own.y, vx = t.vx - (own.vx || 0), vy = t.vy - (own.vy || 0);
      const range = Math.hypot(dx, dy), v2 = vx * vx + vy * vy, dot = dx * vx + dy * vy;
      const closing = range > 0 ? -dot / range : 0, tca = v2 > 0 ? Math.max(0, -dot / v2) : 0;
      const mx = dx + vx * tca, my = dy + vy * tca, miss = Math.hypot(mx, my);
      const sigma = [t.positionSigma, t.velocitySigma].every(v => finite(v) && v >= 0) ?
        t.positionSigma + Math.max(0, packet.time - t.epoch + tca) * t.velocitySigma : null;
      if (c.uncertaintySigma > 0 && sigma === null) return rejected(t, "CPA-uncertainty-unavailable", null, "delivered position and velocity sigma");
      const gate = c.missKm + (c.uncertaintySigma || 0) * (sigma || 0);
      for (const [condition, met, actual, limit] of [
        ["range", range <= c.rangeKm, round(range), c.rangeKm],
        ["closing-speed", closing >= c.minClosingKmS, round(closing), c.minClosingKmS],
        ["time-to-closest-approach", tca <= c.ttcaSeconds, round(tca), c.ttcaSeconds],
        ["miss-distance", miss <= gate, round(miss), round(gate)],
      ]) if (!met) return rejected(t, condition, actual, limit);
      const weakEnvelope = sigma === null ? null : Math.min(c.missKm, 13 + 3 * sigma);
      if (weak && (sigma === null || sigma > 100 || tca > 90 || miss > weakEnvelope))
        return rejected(t, "weak-payload-CPA", { sigma, tca, miss }, { maxSigma: 100, maxTca: 90, maxMiss: weakEnvelope });
      return [{ id: t.id, bearing: Math.atan2(dy, dx), rangeKm: range, closingKmS: closing, tcaSeconds: tca, missKm: miss,
        ...(c.uncertaintySigma > 0 ? { positionSigmaAtCPAKm: sigma, envelopeKm: gate,
          uncertaintyBasis: "additive own delivered position/velocity sigma envelope; constant velocity, not payload identity or a probability" } : {}),
        ...(weak ? { admission: "opt-in-weak-warhead-CPA-v1", positionSigmaAtCPAKm: sigma, envelopeKm: weakEnvelope,
          uncertaintyBasis: "weak warhead evidence ≥.1; CPA ≤90s, sigma(CPA) ≤100km, miss ≤min(authored miss,13km+3sigma); identity and arming unknown" } : {}),
        offset: [mx, my], relative: [vx, vy], evidence, ...(confidence === null ? {} : { bandConfidence: confidence }) }];
    }).sort((a, b) => a.tcaSeconds - b.tcaSeconds || a.missKm - b.missKm || String(a.id).localeCompare(String(b.id)));
  }
  const payloadDefaults = { band: "warhead", minConfidence: .1, rangeKm: 1000, maxAgeSeconds: 15, minClosingKmS: .1,
    ttcaSeconds: 120, missKm: 200 };
  function payloadThreshold(config) {
    const c = { ...payloadDefaults, ...config };
    return `${[...(c.band === "any" ? [] : [c.band]), ...(c.requireBands || [])].join("+") || "any-band"}>=${c.minConfidence};range<=${c.rangeKm}km;tca<=${c.ttcaSeconds}s;` +
      `miss<=${c.missKm}km${c.uncertaintySigma > 0 ? `+${c.uncertaintySigma}sigma(CPA)` : ""};closing>=${c.minClosingKmS}km/s;age<=${c.maxAgeSeconds}s` +
      (c.weakPayloadFallback ? "; OR weak warhead>=.1,CPA<=90s,sigma(CPA)<=100km,miss<=min(authored miss,13km+3sigma)" : "");
  }
  // Commander-owned track-mode laser lists: a reflex never silently replaces them.
  function explicitLaserTargets(own) {
    return (own.inventory || []).filter(m => m.hp > 0 && m.type === "laser").flatMap(m => {
      const mission = { ...own.systems?.laser, ...m.mission }, owners = { ...own.systemOwners?.laser, ...m.missionOwners };
      const ids = mission.targetIds?.length ? mission.targetIds : mission.targetId ? [mission.targetId] : [];
      const owner = owners.targetIds?.kind || owners.targetId?.kind || owners.mode?.kind || "commander";
      return mission.enabled !== false && mission.mode === "track" && ids.length && owner === "commander" ?
        [{ moduleId: m.id, ids, own: !!m.mission }] : [];
    });
  }
  const moduleAuthority = (authority, type) => authority?.moduleMissions &&
    (!authority.moduleSystems || authority.moduleSystems.includes(type));
  function shieldFacing(packet, bearing, authority, posture) {
    const own = packet.own, live = (own.inventory || []).filter(m => m.hp > 0);
    if (!live.some(m => m.type === "shield") || !authority?.systems?.includes("shield")) return null;
    const armed = posture !== "steady" && live.some(m => m.type === "laser");
    const hull = { enabled: true, strategy: armed ? "sync-open" : "steady", ...(armed ? { syncSystem: "laser" } : {}) };
    const modules = moduleAuthority(authority, "shield") ? live.filter(m => m.type === "shield" &&
      finite(({ ...own.systems?.shield, ...m.mission }).width)).map(m => [m.id, { ...hull, mode: "fixed", heading: round(bearing) }]) : [];
    return { systems: { shield: hull }, ...(modules.length ? { moduleMissions: Object.fromEntries(modules) } : {}) };
  }
  function merge(orders, part) {
    if (!part) return orders;
    return { ...orders, ...(part.flight ? { flight: part.flight } : {}),
      ...(part.systems ? { systems: { ...orders.systems, ...part.systems } } : {}),
      ...(part.moduleMissions ? { moduleMissions: { ...orders.moduleMissions, ...part.moduleMissions } } : {}) };
  }
  function payloadDefense(r, packet, review = {}, flightSubject = packet.own, cue) {
    const c = { ...payloadDefaults, ...r.payloadDefense }, own = packet.own, nearMisses = [];
    const threats = payloadThreats(packet, c, nearMisses);
    const base = { met: threats.length > 0, value: threats[0] ? { contact: threats[0].id, tcaSeconds: round(threats[0].tcaSeconds),
      missKm: round(threats[0].missKm), closingKmS: round(threats[0].closingKmS), ...(threats[0].bandConfidence !== undefined ?
        { band: threats[0].bandConfidence } : {}),
      ...(threats[0].admission ? { admission: threats[0].admission } : {}),
      ...(c.uncertaintySigma > 0 || threats[0].admission ? { positionSigmaAtCPAKm: threats[0].positionSigmaAtCPAKm,
        envelopeKm: threats[0].envelopeKm, uncertaintyBasis: threats[0].uncertaintyBasis } : {}),
      ...(c.evade ? { ratedDisplacementByCPAKm: .5 * (own.acceleration || 0) * c.power *
        Math.min(c.evadeSeconds, threats[0].tcaSeconds) ** 2,
        lead: threats[0].tcaSeconds < c.evadeSeconds ? "CPA precedes burn completion; no blast-clearance guarantee" : "burn fits before CV CPA" } : {}) } : "no-delivered-payload-threat",
      threshold: payloadThreshold(c) };
    if (nearMisses.length) Object.assign(base, { nearMisses, omittedNearMisses: nearMisses.omitted || 0 });
    if (!base.met && nearMisses.length) base.predicate = { ...nearMisses[0],
      nearMisses, omittedNearMisses: nearMisses.omitted || 0 };
    if (!base.met) {
      const candidate = (c.band !== "any" || c.requireBands?.length) &&
        payloadThreats(packet, { ...c, band: "any", requireBands: [] })[0];
      if (!candidate) return base;
      const Law = spectralLaw(), bands = [...(c.band !== "any" ? [c.band] : []), ...(c.requireBands || [])];
      const track = (packet.contacts || []).find(t => t.id === candidate.id);
      const evidence = bands.map(band => {
        const e = Law?.bandEvidence(track.bands, band, packet.time);
        return { band, confidence: e?.confidence ?? null, epoch: e?.epoch ?? null };
      });
      return { ...base, reason: "payload-band-gate",
        value: { contact: candidate.id, tcaSeconds: round(candidate.tcaSeconds), missKm: round(candidate.missKm), evidence,
          scope: "This closing ranged hypothesis fails the authored band gate; weak bands do not exclude a blast threat." },
        predicate: { condition: "payload-band-gate", actual: evidence,
          threshold: { minConfidence: c.minConfidence, maxAgeSeconds: c.maxAgeSeconds }, met: false,
          nearMisses, omittedNearMisses: nearMisses.omitted || 0 },
        recovery: "Keep this band gate, or explicitly preview weakPayloadFallback:true (fresh warhead≥.1, CPA≤90s, sigma(CPA)≤100km, miss≤min(authored miss,13km+3sigma)); review departure authority and objective cost before sealing. band:'any',uncertaintySigma:3 is a separate broader policy." };
    }
    const top = threats[0], authority = packet.standingOrders?.authority, live = (own.inventory || []).filter(m => m.hp > 0);
    const skipped = [];
    let orders = {};
    if (c.laser && live.some(m => m.type === "laser")) {
      const ids = threats.map(t => t.id);
      if (!authority?.systems?.includes("laser")) skipped.push("laser-authority");
      else if (c.urgentThreatFallback && !moduleAuthority(authority, "laser")) skipped.push("module-authority");
      else {
        const list = [...new Set([...ids, ...tracks(packet, c.maxAgeSeconds).map(t => t.id)])].slice(0, 8);
        const laser = { enabled: true, mode: "track", targetIds: list, targetId: list[0] };
        const modules = c.urgentThreatFallback ? live.filter(m => m.type === "laser").flatMap(m => {
          const current = commands().moduleSettings(own, m);
          const prior = current.mode === "track" && (current.targetIds?.length ? current.targetIds : current.targetId ? [current.targetId] : null);
          return prior ? [[m.id, { targetIds: [...new Set([...prior, ...ids])].slice(0, 64), targetId: prior[0] }]] : [];
        }) : [];
        orders = merge(orders, { systems: { laser }, ...(modules.length ? { moduleMissions: Object.fromEntries(modules) } : {}) });
      }
    }
    if (c.shield) {
      const b = beam(packet), part = shieldFacing(packet, b ? b.bearing : top.bearing, authority);
      if (part) orders = merge(orders, part);
      else if (live.some(m => m.type === "shield")) skipped.push("shield-authority");
    }
    const last = review.responses?.[r.id];
    const usedEvidence = last?.threat?.id === top.id && measuredAt((packet.contacts || []).find(c => c.id === top.id) || {}) <= last.at;
    if (c.evade && cue?.threat?.id !== top.id && !usedEvidence) {
      const blocked = !c.allowFlightChange ? "flight-not-authorised" : capturing(own) && !c.return ? "capturing-site-held" :
        !authority?.flightModes?.includes("burn") ? "burn-authority" : !(own.acceleration > 0) ? "no-rated-drive" :
          activeFlight(flightSubject, "withdrawal") ? "withdrawal-active" : activeFlight(flightSubject, "evasion") ? "evasion-active" : null;
      if (blocked) skipped.push(blocked);
      else {
        const [mx, my] = top.offset, [vx, vy] = top.relative;
        const side = String(own.id).localeCompare(String(top.id)) < 0 ? -1 : 1;
        const heading = Math.hypot(mx, my) > 1 ? Math.atan2(-my, -mx) : wrap(Math.atan2(vy, vx) + side * Math.PI / 2);
        orders = merge(orders, { flight: { mode: "burn", heading: round(heading), power: c.power, duration: c.evadeSeconds } });
      }
    }
    const result = { ...base, threat: { id: top.id, bearing: round(top.bearing), evidence: top.evidence,
      interpretation: c.band === "any" && !c.requireBands?.length ? "closing enemy hypothesis; no payload identification" :
        c.requireBands?.length ? "possible payload; band combination is not payload identification" : "delivered spectral hypothesis" }, threats: threats.length,
      ...(skipped.length ? { skipped } : {}) };
    if (!Object.keys(orders).length) return { ...result, reason: skipped[0] || "nothing-to-change" };
    return { ...result, orders, cue: true, duration: c.duration, partial: true,
      ...(orders.flight ? c.return ? { payloadReturn: true } : { temporaryFlight: true, flightDuration: c.evadeSeconds } : {}) };
  }
  function protectedTerminal(r, packet, review, flightSubject) {
    const c = r.protectedTerminal, own = packet.own, evasion = activeFlight(flightSubject, "evasion");
    const layer = evasion?.ownerId === r.id ? ledger().flightUnder(flightSubject, evasion) : null;
    const published = own.captain?.responseState?.[0]?.monitor?.reactions?.evasion;
    const resume = layer || (published?.active && published.responseId === r.id ? published.restores : null);
    const saved = resume?.flight || own.flight, progress = resume ? resume.progress : own.flightProgress;
    const flight = saved?.mode === "sequence" ? saved.legs?.[progress?.index || 0] : saved;
    const base = { met: flight?.mode === "strike", value: flight?.contactId || "no-strike-leg", threshold: "own active strike leg" };
    if (!base.met) return base;
    const authority = packet.standingOrders?.authority, live = (own.inventory || []).filter(m => m.hp > 0);
    if (!live.some(m => m.type === "warhead")) return { ...base, reason: "no-live-warhead" };
    const types = ["sensor", "laser", "shield", "deceiver"].filter(type => live.some(m => m.type === type));
    if (types.some(type => !moduleAuthority(authority, type) || !authority.systems?.includes(type)))
      return { ...base, reason: "cold-systems-authority" };
    const resolved = Targeting.resolve(packet.own, flight.contactId, packet.contacts || [], packet.time);
    const target = resolved && !trackGate(resolved, packet, c.maxAgeSeconds) ? resolved : null;
    const bearing = target && Math.atan2(pose(target, packet.time).y - own.y, pose(target, packet.time).x - own.x);
    const systems = {};
    for (const type of types) systems[type] = type === "sensor" ? { active: false,
      ...(own.systems?.sensor?.groups?.length ? { groups: own.systems.sensor.groups.map(g => ({ ...copy(g), active: false })) } : {}) } :
      type === "deceiver" ? { effect: "conceal", mode: "fixed", width: c.width, signalTargetId: "self",
        schedule: { period: 2, duty: 1, phase: 0 },
        concealBands: copy(c.concealBands), projectBands: null,
        ...(({ allocation: "manual" })), ...(finite(bearing) ? { heading: bearing } : {}),
        ...(own.systems?.deceiver?.groups?.length ? { groups: own.systems.deceiver.groups.map(g => ({ ...copy(g),
          effect: "conceal", mode: "fixed", width: c.width, signalTargetId: "self", schedule: { period: 2, duty: 1, phase: 0 },
          concealBands: copy(c.concealBands), projectBands: null,
          ...(({ allocation: "manual" })),
          ...(finite(bearing) ? { heading: bearing } : {}) })) } : {}) } : { enabled: false };
    const modules = Object.fromEntries(live.filter(m => types.includes(m.type) && m.mission).map(m =>
      [m.id, Object.fromEntries(Object.entries(systems[m.type]).filter(([k]) => k !== "groups"))]));
    const orders = { systems, ...(Object.keys(modules).length ? { moduleMissions: modules } : {}) };
    const b = beam(packet), damageAt = packet.lastDamageAt;
    const pressureAt = Math.max(b?.lastAt ?? -Infinity, finite(damageAt) && packet.time >= damageAt &&
      packet.time - damageAt <= c.maxAgeSeconds ? damageAt : -Infinity);
    const history = review.evasionHistory || published;
    let skip = !finite(pressureAt) ? "no-delivered-fire-or-damage" : evasion || published?.active ? "evasion-active" :
      pressureAt <= (history?.startedAt ?? -Infinity) ? "evidence-already-handled" :
      (history?.count || 0) >= c.maxCount ? "count-exhausted" :
      packet.time < (history?.startedAt ?? -Infinity) + c.cooldown ? "cooldown" :
      !c.allowFlightChange || !authority.flightModes?.includes("burn") ? "flight-not-authorised" :
      !(own.acceleration > 0) ? "no-rated-drive" : !b && !finite(bearing) ? "no-fresh-direction" : null;
    if (!skip) {
      const side = String(own.id).localeCompare(String(flight.contactId)) < 0 ? -1 : 1;
      orders.flight = { mode: "burn", heading: wrap((b?.bearing ?? bearing) + side * Math.PI / 2), power: c.power, duration: c.evadeSeconds };
    }
    return { ...base, orders, cue: true, duration: 5, partial: true,
      threat: { id: flight.contactId, bearing: finite(bearing) ? bearing : own.systems?.deceiver?.heading || 0 },
      value: { target: flight.contactId, concealment: target ? "target-cued" : "last-heading-target-stale",
        pressure: finite(pressureAt) ? { at: pressureAt, source: b?.lastAt === pressureAt ? "own-received-fire" : "own-damage" } : "none" },
      skipped: [...(skip ? [skip] : []), ...(!target ? ["target-estimate-unavailable"] : [])],
      ...(orders.flight ? { temporaryFlight: true, flightDuration: c.evadeSeconds } : {}) };
  }
  function steadyShield(r, packet) {
    const c = r.steadyShield, own = packet.own, b = beam(packet);
    const fresh = tracks(packet, c.maxAgeSeconds).map(t => {
      const dx = t.x - own.x, dy = t.y - own.y, vx = t.vx - (own.vx || 0), vy = t.vy - (own.vy || 0);
      const range = Math.hypot(dx, dy), v2 = vx * vx + vy * vy, dot = dx * vx + dy * vy;
      return { id: t.id, bearing: Math.atan2(dy, dx), range, tca: dot < 0 && v2 > 0 ? -dot / v2 : Infinity };
    }).filter(t => t.range <= c.rangeKm).sort((a, b) => a.tca - b.tca || a.range - b.range || String(a.id).localeCompare(String(b.id)));
    const source = b ? { id: "received-fire", bearing: b.bearing } : fresh[0];
    const base = { met: !!source, value: source ? { source: source.id, bearing: round(source.bearing) } : "no-fresh-threat-bearing",
      threshold: `fire<=30s else track<=${c.maxAgeSeconds}s,<=${c.rangeKm}km` };
    if (!base.met) return base;
    const authority = packet.standingOrders?.authority;
    const part = c.facingOnly ? shieldHeading(own, source.bearing, authority) :
      shieldFacing(packet, source.bearing, authority, c.posture);
    if (c.facingOnly && !part) return { ...base, reason: "no-enabled-shield-facing" };
    if (!part) return { ...base, reason: "shield-authority" };
    return { ...base, threat: { id: source.id, bearing: round(source.bearing) }, orders: part, cue: true, duration: c.duration };
  }
  function shieldHeading(own, bearing, authority) {
    if (!authority?.systems?.includes("shield") || !moduleAuthority(authority, "shield")) return null;
    const modules = (own.inventory || []).filter(m => m.type === "shield" && m.hp > 0 &&
      (m.mission?.enabled ?? own.systems?.shield?.enabled) !== false &&
      finite(({ ...own.systems?.shield, ...m.mission }).width))
      .map(m => [m.id, { mode: "fixed", heading: round(bearing) }]);
    return modules.length ? { moduleMissions: Object.fromEntries(modules) } : null;
  }
  const cargoSlots = own => (own.cargoModules || []).map(c => typeof c === "string" ? c : c.moduleId).filter(Boolean);
  const escaping = own => (own.flight?.mode === "sequence" ?
    own.flight.legs?.[own.flightProgress?.index ?? 0]?.mode : own.flight?.mode) === "escape";
  const pickupPending = (own, last) => (own.layer ?? 0) === 0 && !escaping(own) &&
    cargoSlots(own).some(id => !last?.pickupSlots?.includes(id));
  function pickupEscape(r, packet, review) {
    const c = r.pickupEscape, own = packet.own, slots = cargoSlots(own);
    const met = pickupPending(own, review.responses?.[r.id]);
    const base = { met, value: slots.length, threshold: "new own occupied capture slot in layer 0; once per pickup" };
    if (!met) return base;
    if (!c.allowFlightChange) return { ...base, reason: "flight-not-authorised" };
    if (!["capture", "drive"].every(type => own.inventory?.some(m => m.hp > 0 && m.type === type)))
      return { ...base, reason: "operational-capture-and-drive-required" };
    const radial = Math.atan2(own.y, own.x), headings = c.heading !== undefined ? [c.heading] : [radial];
    if (c.heading === undefined) for (let i = 1; i < 18; i++) headings.push(radial + i * Math.PI / 36, radial - i * Math.PI / 36);
    const heading = headings.find(angle => (packet.bodies || []).every(b => {
      const dx = b.x - own.x, dy = b.y - own.y;
      const ux = Math.cos(angle), uy = Math.sin(angle), ahead = Math.max(0, dx * ux + dy * uy);
      return Math.hypot(dx - ahead * ux, dy - ahead * uy) > b.radius;
    }));
    return heading === undefined ? { ...base, reason: "no-body-clear-outward-heading",
      recovery: "Keep current flight and plot a body-clear departure from the carrier." } :
      { ...base, orders: { flight: { mode: "escape", heading: wrap(heading) } } };
  }
  const measuredAt = c => c.measurementEpoch ?? c.measurement?.epoch ?? c.provenance?.observedAt ?? c.epoch;
  const contactMatches = (c, ids) => !ids?.length || ids.some(id => Targeting.matches(c, id));
  function fireTracks(c, packet) {
    const result = tracks(packet, c.maxAgeSeconds).filter(t => contactMatches(t, c.contactIds));
    return c.contactIds ? result.sort((a, b) => c.contactIds.findIndex(id => contactMatches(a, [id])) -
      c.contactIds.findIndex(id => contactMatches(b, [id]))) : result;
  }
  function fireBatteries(c, target, time) {
    const fc = target.fireControl;
    return fc && finite(fc.evaluatedAt) && time >= fc.evaluatedAt && time - fc.evaluatedAt <= 1 ?
      (fc.batteries || []).filter(b => b.moduleIds?.some(id => c.moduleIds.includes(id))) : [];
  }
  function laserChanges(packet, ids, patch) {
    const Cmd = commands(), result = {};
    for (const m of packet.own.inventory || []) if (m.hp > 0 && m.type === "laser" && ids.includes(m.id)) {
      const current = Cmd.moduleSettings(packet.own, m);
      const changed = Object.fromEntries(Object.entries(patch).filter(([k, v]) => !deepEqual(current[k], v)));
      if (Object.keys(changed).length) result[m.id] = changed;
    }
    return result;
  }
  function sensorOrders(own, ids, patch) {
    const live = (own.inventory || []).filter(m => m.hp > 0 && m.type === "sensor");
    const changed = new Set(live.filter(m => ids.includes(m.id) && Object.entries(patch).some(([k, v]) =>
      !deepEqual(commands().moduleSettings(own, m)[k], v))).map(m => m.id));
    if (!changed.size) return null;
    const source = own.systems?.sensor?.groups?.length ? copy(own.systems.sensor.groups) :
      [{ policy: "coverage", focusWidth: .7, ...copy(own.systems?.sensor || {}),
        id: "captain-search", name: "Search", moduleIds: own.inventory.filter(m => m.type === "sensor").map(m => m.id) }];
    for (const g of source) delete g.groups;
    const used = new Set(source.map(g => g.id)), groups = [];
    for (const g of source) {
      const selected = g.moduleIds.filter(id => changed.has(id)), rest = g.moduleIds.filter(id => !changed.has(id));
      if (!selected.length) { groups.push(g); continue; }
      if (!rest.length) { groups.push({ ...g, ...copy(patch) }); continue; }
      let n = 0; while (used.has(`captain-cue-${n}`)) n++;
      const id = `captain-cue-${n}`; used.add(id);
      groups.push({ ...g, moduleIds: rest }, { ...g, ...copy(patch), id, moduleIds: selected });
    }
    return { systems: { sensor: { groups } } };
  }
  function fireAuthority(c, packet, type = "laser") {
    const a = packet.standingOrders?.authority;
    return a?.systems?.includes(type) && moduleAuthority(a, type);
  }
  function fireQuality(r, packet, review, flightSubject) {
    const c = r.fireQuality, own = packet.own, last = review.responses?.[r.id] || {};
    const laserModules = (own.inventory || []).filter(m => m.hp > 0 && m.type === "laser" && c.moduleIds.includes(m.id));
    const intended = fireTracks(c, packet).filter(t => laserModules.some(m => {
      const mission = commands().moduleSettings(own, m), ids = mission.targetIds?.length ? mission.targetIds :
        mission.targetId ? [mission.targetId] : [];
      return mission.enabled !== false && (mission.mode !== "track" || contactMatches(t, ids));
    }));
    const qualityReasons = ["hit-probability-floor", "target-occluded", "friendly-beam-obstruction", "pointing-arc", "cadence"];
    const rows = intended.flatMap(t => fireBatteries(c, t, packet.time).filter(b =>
      (b.reasons || []).every(reason => qualityReasons.includes(reason))).map(b => ({ target: t, battery: b,
        probability: b.standardProbability?.value })));
    const usable = rows.some(x => finite(x.probability) && x.probability >= c.probabilityFloor &&
      !(x.battery.reasons || []).some(reason => ["target-occluded", "friendly-beam-obstruction", "pointing-arc"].includes(reason)));
    const blocked = rows.filter(x => finite(x.probability) && x.probability < c.probabilityFloor ||
      x.battery.reasons?.some(reason => ["target-occluded", "friendly-beam-obstruction"].includes(reason)))
      .sort((a, b) => (b.probability ?? -1) - (a.probability ?? -1) || a.target.id.localeCompare(b.target.id));
    const bad = !usable && blocked.length > 0;
    const old = last.conditionState;
    const since = bad ? old?.since !== null && finite(old?.since) && packet.time >= old.lastAt &&
      packet.time - old.lastAt <= c.maxGapSeconds ? old.since : packet.time : null;
    const top = blocked[0], elapsed = since === null ? 0 : packet.time - since;
    const value = { contact: top?.target.id ?? null, probability: top?.probability ?? null,
      ...(top?.battery.engagedContactId ? { engagedContactId: top.battery.engagedContactId } : {}),
      reasons: top?.battery.reasons || [], evidenceAt: top ? measuredAt(top.target) : null,
      since, elapsedSeconds: round(elapsed), sampling: `consecutive own evaluations, gaps≤${c.maxGapSeconds}s` };
    const base = { met: bad && elapsed >= c.belowSeconds, value,
      threshold: { probabilityFloor: c.probabilityFloor, seconds: c.belowSeconds },
      conditionState: { since, lastAt: packet.time } };
    const fail = reason => ({ ...base, reason });
    if (!fireAuthority(c, packet)) return fail("authority-denied");
    if (!laserModules.length) return fail("no-live-laser");
    if (!bad) return fail(usable ? "usable-solution" : "no-current-eligible-solution");
    if (!base.met) return fail("quality-dwell");
    const skipped = [], bearing = Math.atan2(top.target.y - own.y, top.target.x - own.x);
    for (const action of c.actions) {
      let orders = null, temporaryFlight = false;
      if (action === "hold-fire") orders = { moduleMissions: laserChanges(packet, c.moduleIds, { enabled: false }) };
      if (action === "next-target" || action === "ally-fix") {
        const pool = fireTracks(c, packet).filter(t => t.id !== top.target.id &&
          (action !== "ally-fix" || c.allyIds.includes(t.origin?.observerId ?? t.provenance?.originId)));
        const next = pool.find(t => fireBatteries(c, t, packet.time).some(b =>
          b.eligible && b.standardProbability?.value >= c.probabilityFloor));
        if (next) orders = { moduleMissions: laserChanges(packet, c.moduleIds,
          { enabled: true, mode: "track", targetId: next.id, targetIds: [next.id] }) };
        else skipped.push(action === "ally-fix" ? "awaiting-authorized-delivered-ally-fix" : "no-next-eligible-contact");
      }
      if (action === "face") {
        if (top.battery.reasons?.includes("pointing-arc")) orders = {
          moduleMissions: laserChanges(packet, c.moduleIds, { heading: bearing }) };
        else skipped.push("facing-cannot-clear-interposer");
      }
      if (action === "range") {
        const sensors = (own.inventory || []).filter(m => m.hp > 0 && m.type === "sensor" && c.sensorModuleIds.includes(m.id));
        if (!fireAuthority(c, packet, "sensor")) skipped.push("ranging-authority");
        else if (!sensors.length) skipped.push("no-live-sensor");
        else orders = sensorOrders(own, sensors.map(m => m.id),
          { mode: "track", targetId: top.target.id, active: true, schedule: null, width: c.width, focusWidth: c.width });
      }
      if (action === "lateral") {
        const b = c.lateral, a = own.acceleration * b.power, displacement = .5 * a * b.seconds ** 2;
        value.lateral = { propulsiveOffsetKm: round(displacement), maxDisplacementKm: b.maxDisplacementKm,
          power: b.power, seconds: b.seconds, side: b.side, basis: "relative to unchanged coasting velocity; no total-travel or clearance guarantee" };
        const reason = capturing(own) ? "capturing-site-held" : !packet.standingOrders?.authority?.flightModes?.includes("burn") ?
          "burn-authority" : !(a > 0) ? "no-rated-drive" : activeFlight(flightSubject, "evasion") ? "evasion-active" :
            displacement > b.maxDisplacementKm ? "lateral-displacement-budget" : null;
        if (reason) skipped.push(reason);
        else if (!top.battery.reasons?.some(s => ["target-occluded", "friendly-beam-obstruction"].includes(s)))
          skipped.push("no-delivered-obstruction");
        else { orders = { flight: { mode: "burn", heading: wrap(bearing + b.side * Math.PI / 2),
          power: b.power, duration: b.seconds } }; temporaryFlight = true; }
      }
      if (orders && (orders.flight || orders.systems || Object.keys(orders.moduleMissions || {}).length))
        return { ...base, orders, ...(temporaryFlight ? { temporaryFlight: true, flightDuration: c.lateral.seconds } :
          { cue: true, duration: c.duration }), threat: { id: top.target.id, bearing },
          value: { ...value, action, scope: "authored modules only; no laser energy reserve/recharge model; no guaranteed clearance" },
          ...(skipped.length ? { skipped } : {}) };
    }
    return { ...base, reason: skipped[0] || "nothing-to-change", skipped,
      recovery: "Inspect the named gate; change only the intended action/module permission, or retain the current orders." };
  }
  function coldHunter(r, packet, review) {
    const c = r.coldHunter, own = packet.own, last = review.responses?.[r.id] || {};
    const candidates = fireTracks(c, packet), companions = (packet.contacts || []).filter(t =>
      t.kind === "track" && t.layer === own.layer && [t.x, t.y, t.vx, t.vy, t.epoch, measuredAt(t)].every(finite) &&
      !(t.deliveredAt > packet.time) && packet.time >= t.epoch && packet.time >= measuredAt(t) &&
      packet.time - measuredAt(t) <= c.maxAgeSeconds).map(t => pose(t, packet.time));
    let target = null, battery = null, reason = "no-isolated-contact", actual = null, declinedCount = 0;
    const declined = [], miss = condition => {
      if (!declinedCount) { reason = condition; }
      if (declined.length < 4) declined.push({ reason: condition, ...actual });
      declinedCount++;
    };
    for (const t of candidates) {
      const others = companions.filter(o => o.id !== t.id && !o.aliases?.includes(t.id) && !t.aliases?.includes(o.id) &&
        !o.aliases?.some(id => t.aliases?.includes(id)));
      const sigma = t.positionSigma + (packet.time - t.epoch) * t.velocitySigma;
      const nearest = others.length ? Math.min(...others.map(o => Math.max(0,
        Math.hypot(o.x - t.x, o.y - t.y) - 3 * (sigma + o.positionSigma + (packet.time - o.epoch) * o.velocitySigma)))) : null;
      const dx = t.x - own.x, dy = t.y - own.y, rangeKm = Math.hypot(dx, dy);
      const closingKmS = rangeKm > 0 ? -(dx * (t.vx - own.vx) + dy * (t.vy - own.vy)) / rangeKm : 0;
      actual = { contact: t.id, nearestCompanionLowerKm: nearest, sigmaKm: sigma, rangeKm, closingKmS,
        evidenceAt: measuredAt(t), isolation: nearest === null ? "no-delivered-companion; explicitly allowed" : "fresh delivered hypotheses only, 3sigma separation lower bound; unseen companions unknown" };
      if (nearest === null ? !c.allowSingleContact : !(nearest > c.isolationKm)) { miss("no-isolated-contact"); continue; }
      if (!finite(sigma) || sigma > c.maxSigmaKm) { miss("sigma-too-large"); continue; }
      if (rangeKm > c.rangeKm) { miss("out-of-range"); continue; }
      if (!(closingKmS >= c.minClosingKmS) || !(closingKmS > 0)) { miss("not-closing"); continue; }
      battery = fireBatteries(c, t, packet.time).find(b => b.eligible ||
        b.reasons?.length && b.reasons.every(reason => reason === "cadence") &&
        finite(b.standardProbability?.value) && b.standardProbability.value >= b.standardProbability.threshold);
      if (!battery) { miss("no-eligible-shot"); continue; }
      target = t; break;
    }
    if (!target && declined.length) actual = { ...declined[0], declined, omitted: declinedCount - declined.length };
    const cooldown = finite(last.conditionState?.engagedAt) ?
      Math.max(0, c.cooldown - (packet.time - last.conditionState.engagedAt)) : 0;
    const same = target && last.threat?.id && contactMatches(target, [last.threat.id]);
    if ((last.count || 0) >= c.maxCount && !same) { target = null; reason = "count-exhausted"; }
    if (cooldown > 0 && target && !same) { target = null; reason = "cooldown"; }
    const authorised = fireAuthority(c, packet) && (!c.sensorModuleIds?.length || fireAuthority(c, packet, "sensor"));
    if (!authorised) return { met: false, value: actual, threshold: c, reason: "authority-denied" };
    const modules = {};
    for (const id of c.moduleIds) Object.assign(modules, laserChanges(packet, [id],
      target && battery.moduleIds.includes(id) ? { enabled: true, mode: "track", targetId: target.id, targetIds: [target.id] } : { enabled: false }));
    const fired = last.conditionState?.fired || finite(own.fireLedger?.lastFireAt) &&
      own.fireLedger.lastFireAt <= packet.time && own.fireLedger.lastFireAt > (own.hunterFireBaseline ?? -Infinity) &&
      own.fireLedger.lastFireAt >= (own.captainInstalledAt ?? own.captain?.installedAt ?? packet.time);
    const sensors = !fired && c.sensorModuleIds?.length ? sensorOrders(own, c.sensorModuleIds, { active: false }) : null;
    const base = { met: !!target, value: actual, threshold: { isolationKm: c.isolationKm, maxSigmaKm: c.maxSigmaKm,
      rangeKm: c.rangeKm, minClosingKmS: c.minClosingKmS }, reason: target ? "engage" : reason,
      predicate: { condition: target ? "engage" : reason, actual,
        threshold: { isolationKm: c.isolationKm, maxSigmaKm: c.maxSigmaKm, rangeKm: c.rangeKm, minClosingKmS: c.minClosingKmS },
        met: !!target },
      conditionState: { ...last.conditionState, ...(fired ? { fired: true } : {}) } };
    if (!Object.keys(modules).length && !sensors) return { ...base, reason: target ? "engagement-active" : reason };
    return { ...base, orders: merge(Object.keys(modules).length ? { moduleMissions: modules } : {}, sensors), guardHold: !target || !!same, fireEngage: !!target && !same,
      ...(target ? { threat: { id: target.id, bearing: Math.atan2(target.y - own.y, target.x - own.x) } } : {}) };
  }
  function plan(r, packet, review = {}, flightSubject = packet.own, expiry = activeCue(flightSubject, r.id)) {
    const k = kind(r);
    if (!k) return null;
    if (review.responses?.[r.id]?.schemaSuspension)
      return { met: false, reason: "schema-suspended", value: review.responses[r.id].schemaSuspension,
        threshold: "correct named settings or replace the response; standing orders retained",
        recovery: review.responses[r.id].schemaSuspension.recovery };
    const cue = expiry?.kind === "cue" ? expiry : undefined;
    const result = ({ laneClearance: lane, launch, ranging, payloadDefense, steadyShield, protectedTerminal,
      fireQuality, coldHunter, pickupEscape })[k](r, packet, review, flightSubject, cue), c = r[k];
    const last = review.responses?.[r.id] || {}, count = k === "pickupEscape" ?
      Number(!result.met && cargoSlots(packet.own).some(id => last.pickupSlots?.includes(id))) : last.count || 0;
    const cooldown = finite(last.at) ? Math.max(0, (c.cooldown ?? 0) - (packet.time - last.at)) : 0;
    const authority = packet.standingOrders?.authority;
    // Per-part authority is resolved inside the payload/shield planners.
    if (result.orders && !["payloadDefense", "steadyShield", "protectedTerminal", "fireQuality", "coldHunter"].includes(k) && (k === "ranging" ? !authority?.systems?.includes("sensor") :
      !authority?.flightModes?.includes(k === "launch" ? "strike" : k === "pickupEscape" ? "escape" : "burn"))) result.reason = "authority-denied";
    // A held cue keeps one engagement: a moved bearing, a new threat or expiry with the threat still
    // present extends it (no count/cooldown), retaining the original pre-response settings.
    const held = !["ranging", "fireQuality"].includes(k) && cue && result.orders;
    if (held && !result.orders.flight && cue.at > packet.time + 1e-8 && cue.threat?.id === result.threat?.id &&
        Math.abs(wrap(cue.threat?.bearing - result.threat?.bearing)) <= .15) result.reason = "response-active";
    else if (held) result.extension = true;
    else if (!["protectedTerminal", "coldHunter", "pickupEscape"].includes(k) && c.maxCount !== null && count >= c.maxCount) result.reason = "count-exhausted";
    else if (!["protectedTerminal", "coldHunter"].includes(k) && cooldown > 1e-8) result.reason = "cooldown";
    if (k === "coldHunter" && result.orders) delete result.reason;
    if (k === "laneClearance" && activeFlight(flightSubject, "evasion") || ["ranging", "fireQuality"].includes(k) && cue?.at > packet.time)
      result.reason = "response-active";
    if (result.reason) delete result.orders;
    if (k === "launch" && result.reason) {
      const gates = {
        cooldown: [round(cooldown), 0],
        "count-exhausted": [count, `<${c.maxCount}`],
        "authority-denied": [authority?.flightModes || [], "strike"],
        "flight-not-authorised": [c.allowFlightChange, true],
        "capturing-lane-held": [capturing(packet.own), false],
        "waiting-ranged-enemy-track": [tracks(packet, c.maxAgeSeconds).length, ">=1"],
        "no-live-payload-drive": [{ warheads: packet.own.inventory?.filter(m => m.type === "warhead" && m.hp > 0).length || 0,
          acceleration: packet.own.acceleration }, { warheads: ">=1", acceleration: ">0" }],
      };
      const [actual, threshold] = gates[result.reason] || [null, "authorised usable launch"];
      result.predicate = { condition: result.reason, actual, threshold, met: false };
    }
    if (result.acquisition && !result.predicate) result.predicate = {
      condition: result.reason || result.acquisition.status, actual: result.value, threshold: result.threshold,
      acquisition: result.acquisition };
    return { ...result, cooldown: round(cooldown), remaining: c.maxCount === null ? null : Math.max(0, c.maxCount - count) };
  }
  function trace(previous, result, at) {
    const predicate = result.predicate || { condition: result.reason || "not-met", actual: result.value, threshold: result.threshold };
    const latest = { at, ...copy(predicate), met: result.guardHold !== undefined ? !!result.met : !!result.orders,
      ...(result.guardHold !== undefined ? { writeReady: !!result.orders, action: result.fireEngage ? "engage" : "withhold" } : {}) };
    const transitions = (previous?.transitions || []).map(copy), old = previous?.latest;
    if (!old || old.condition !== latest.condition || old.met !== latest.met) transitions.push(latest);
    return { latest, transitions: transitions.slice(-8), omitted: (previous?.omitted || 0) + Math.max(0, transitions.length - 8) };
  }
  function launchForecast(r, packet, result, review) {
    const entry = (t, p, radius) => {
      const dx = t.x - p.x, dy = t.y - p.y, vx = t.vx - (p.vx || 0), vy = t.vy - (p.vy || 0);
      const c = dx * dx + dy * dy - radius * radius, a = vx * vx + vy * vy, b = 2 * (dx * vx + dy * vy);
      if (c <= 0) return 0;
      const d = b * b - 4 * a * c;
      if (!(a > 0) || b >= 0 || d < 0) return null;
      return (-b - Math.sqrt(d)) / (2 * a);
    };
    const fresh = tracks(packet, r.launch.maxAgeSeconds);
    const protectedHulls = [packet.own, ...(packet.intelligence?.friendly || [])].filter(p =>
      r.launch.protectedIds.includes(p.id) && p.layer === packet.own.layer &&
      (p === packet.own || packet.time >= p.epoch && packet.time - p.epoch <= r.launch.maxAgeSeconds))
      .map(p => p === packet.own ? p : pose(p, packet.time));
    const points = [...protectedHulls, ...(r.launch.point ? [r.launch.point] : [])].filter(p => p.layer === packet.own.layer);
    const arrival = fresh.flatMap(t => points.map(p => entry(t, p, p.radius || 0))).filter(finite);
    const gate = fresh.flatMap(t => points.map(p => entry(t, p, r.launch.rangeKm))).filter(finite);
    const earliest = gate.length ? Math.max(Math.min(...gate), result.cooldown || 0) : null;
    const seconds = earliest === null ? null : earliest + 1e-6;
    const future = !result.orders && seconds > 0 && plan(r, { ...packet, time: packet.time + seconds,
      own: { ...packet.own, x: packet.own.x + packet.own.vx * seconds,
        y: packet.own.y + packet.own.vy * seconds } }, review);
    return { usableLaunchSeconds: result.orders ? 0 : future?.orders ? round(earliest) : null,
      rangeGateEntrySeconds: gate.length ? round(Math.min(...gate)) : null,
      threatArrivalSeconds: arrival.length ? round(Math.min(...arrival)) : null,
      basis: "Forecast only: delivered constant-velocity estimates, unchanged hardware/program, protected hull radius (point:0), no new evidence; retained fixes must stay fresh. Issuance, not impact or survival. Acquisition/relay timing unknown; next review and physical guidance/fuse validation still apply." };
  }
  function rehearsal(program, packet, review = {}, Orders, flightSubject = packet.own) {
    const own = packet.own, rules = packet.public?.rules, at = packet.time;
    const cached = own.captainClocks || own.captain?.clocks;
    const clocks = cached?.at === at ? cached : Orders.clocks(own, at, program, review, rules);
    const fraction = Orders.shieldReserve(own, rules)?.fraction ?? null, trend = review.reactions?.shieldTrend;
    const dt = at - (trend?.time ?? trend?.at ?? at), rate = dt >= 1 && fraction !== null ?
      (trend.fraction - fraction) / dt : null;
    const drain = rate !== null ? { shield: fraction, drainPerSecond: rate,
      secondsToEmpty: rate > 0 ? fraction / rate : null } : review.reactions?.shieldDrain;
    const readiness = copy(review.responses || {});
    Orders.refreshResponseReadiness(program, readiness, at, basis => Orders.shieldReserve(own, rules, basis), [], () => false);
    return (program?.responses || []).map(r => {
      const resolved = plan(r, { ...packet, standingOrders: program }, review, flightSubject);
      const last = readiness[r.id] || {};
      let value = null, threshold = r.when, met = null, candidate = Orders.responseOrders(r, packet);
      if (!resolved) {
        if (r.cover) {
          const state = review.reactions?.cover?.[r.id] || {};
          const projected = copy(state);
          candidate = Orders.coverOrders(r, { ...packet, standingOrders: program }, projected, drain, review.reactions?.shieldBankTrend);
          if (!candidate && state.phase === "withdraw" && state.hasSavedFlight && r.cover.resume &&
              at - (state.lastBeamAt ?? -Infinity) > r.cover.clearSeconds) candidate = { flight: true };
          value = projected.gate?.reserve ?? null;
          threshold = `reserve<${r.cover.reserveFraction}; quiet=${r.cover.clearSeconds}s`; met = !!candidate;
        }
        else if (r.when === "shield-low") { value = Orders.shieldReserve(own, rules, r.shieldBasis)?.fraction ?? null; threshold = `<${r.shieldBelow}`; met = value !== null && value < r.shieldBelow; }
        else if (r.when === "shield-draining") {
          value = drain ? drain.secondsToEmpty ?? "not-draining" : "needs-second-sample";
          threshold = `<${r.secondsToEmpty}s`;
          met = drain ? finite(drain.secondsToEmpty) && drain.secondsToEmpty < r.secondsToEmpty : null;
        }
        else if (r.when === "coverage-loss") {
          const b = beam(packet), pressureAt = Math.max(b?.lastAt ?? -Infinity, packet.lastDamageAt ?? -Infinity);
          const underPressure = at - pressureAt <= (r.pressureSeconds ?? 30);
          const coverage = Orders.protectiveCoverage(own, rules, { at, bearing: b?.bearing });
          value = coverage?.fraction ?? null; threshold = `<${r.coverageBelow};pressure≤${r.pressureSeconds ?? 30}s`;
          met = underPressure && value !== null && value < r.coverageBelow;
        }
        else if (r.when === "incoming-beams") { value = beam(packet)?.lastAt ?? null; threshold = `>${last.at ?? -1}`; met = value !== null && value > (last.at ?? -1); }
        else if (r.when === "damage") { value = Math.max(0, (packet.hpLoss || 0) - (last.hpLoss || 0)); threshold = `>=${r.minHpLoss || ">0"}`; met = value > 0 && value >= (r.minHpLoss || 0); }
        else if (r.when === "depletion-under-fire") {
          const gate = Orders.depletionGate(r, packet, review);
          value = gate; threshold = r.depletion; met = gate.met;
        }
        else if (r.when === "contact-band") { value = Orders.contactBandMatches(r.contactBand, packet.contacts, own, at,
          last.bandMet ? new Set(last.bandIds || []) : null).length; threshold = ">0"; met = value > 0; }
        else if (r.when === "orders") { value = review.signatures?.orders ?? null; threshold = "new-program/flight"; met = !review.signatures; }
        else if (r.when === "flight-failed" || r.when === "flight-complete") {
          value = own.flightProgress?.status ?? null; threshold = r.when.slice(7);
          met = value === threshold && last.at === undefined;
        }
        else { value = "event-publication-required"; threshold = r.when; }
      }
      const strike = r.orders?.flight?.mode === "strike" || r.launch, target = strike && Orders.strikeTarget(r, packet);
      const rebind = target && Orders.strikePolicy(r).rebind === "new-contact" && last.boundContactId &&
        target.id !== last.boundContactId;
      const latching = last.rearmPending || r.when === "shield-low" && last.shieldLow ||
        r.when === "shield-draining" && last.shieldDrain || r.when === "contact-band" && last.bandMet && !rebind ||
        r.when === "coverage-loss" && last.coverageLow || r.when === "depletion-under-fire" && last.depletionMet;
      const evasion = r.evasion && (review.evasionHistory || own.captain?.responseState?.[0]?.monitor?.reactions?.evasion);
      const cooldown = resolved?.cooldown ?? Math.max(0, (r.evasion ? r.evasion.cooldown : r.rearm?.cooldownSeconds || 0) -
        (at - (r.evasion ? evasion?.startedAt ?? -Infinity : last.at ?? -Infinity)));
      const remaining = resolved?.remaining ?? (r.evasion ? Math.max(0, r.evasion.maxCount - (evasion?.count || 0)) : null);
      const work = Orders.objectiveWork(own, at), skipSite = r.whileExtracting === "never" && work.some(row => row.active),
        holdSite = r.whileExtracting === "hold" && work.length > 0;
      const writes = holdSite ? "hold site; no flight write; shields toward delivered fire if configured" :
        r.fireQuality ? `named modules only: ${r.fireQuality.actions.join(",")}; temporary fields restore` :
        r.coldHunter ? "named lasers: engage only on isolated eligible shot, otherwise withhold; named sensors passive before first fire" :
        r.laneClearance ? "rated lateral burn; resume flight/clocks" : r.launch ? "strike target; ordinary fuse" :
        r.ranging ? "sensor group cue; timed restore" : r.protectedTerminal ? "passive/cold systems+target-facing concealment; jink only on own fire/damage" :
        r.payloadDefense ? `${[r.payloadDefense.laser && "laser track threat", r.payloadDefense.shield && "shield face", r.payloadDefense.evade && "rated burn"].filter(Boolean).join("+")}; timed restore` :
        r.steadyShield ? "shield face threat; timed restore" : r.pickupEscape ? "outward escape on own confirmed pickup; no automatic return" :
        r.evasion ? `rated ${r.evasion.direction === "away" ? "open-range" : "lateral"} burn; ${r.evasion.return === false ? "no automatic return" : "resume flight/clocks"}` :
        r.escape ? `flight: authored escape${r.escape.return ? "; validated saved-flight return" : "; no automatic return"}` :
        Object.entries(candidate || {}).flatMap(([k, v]) => k === "systems" || k === "moduleMissions" ?
          Object.entries(v).flatMap(([id, fields]) => Object.keys(fields).map(field => `${id}.${field}`)) : [k]).join("+") || "none";
      const held = capturing(packet.own) && !r.payloadDefense?.return ? "capture held: departure burn withheld while capturing (payload-defense return:{…} explicitly permits withdrawal/return)" : null;
      const preserves = holdSite ? "flight/capture/coupling clocks,unnamed systems" :
        r.protectedTerminal ? "saved strike/clocks,fuse rules; burn disarms and resumed strike re-arms normally" :
        r.payloadDefense ? `${r.payloadDefense.evade ? r.payloadDefense.return ? Orders.returnLabel(r.payloadDefense.return) :
          held || "evade burn interrupts flight, then restores it with clocks" : "flight/capture/clocks"}${
          !r.payloadDefense.laser ? ",laser settings" : r.payloadDefense.urgentThreatFallback ? ",existing laser priority" : ""}` :
        r.steadyShield ? "flight/capture/clocks,lasers,sensors" : r.launch ? "systems/fuse rules" : r.laneClearance ? `${held || "lateral burn, then flight/clocks restored"},systems` :
        r.escape?.return ? `${Orders.returnLabel(r.escape.return)}; unnamed systems/module tasks` :
        r.evasion || candidate?.flight || r.escape || r.pickupEscape ? "unnamed systems" : "flight/capture/clocks,unnamed systems";
      const gate = last.schemaSuspension ? "schema-suspended" : last.strikeSuspension ? "strike-suspended" :
        r.when === "contact-band" && r.orders?.flight?.mode === "strike" && !target ?
          Orders.strikePolicy(r).binding === "designated" ? "designated-contact-does-not-qualify" : "strike-trigger-needs-range" :
        resolved?.reason || (skipSite ? "active-site-work-held" : evasion?.active ? "response-active" : remaining === 0 ? "count-exhausted" :
        cooldown > 1e-8 ? "cooldown" : latching ? "rearm-pending" : (resolved?.met ?? met) === null ? "current-value-unavailable" : null);
      return { id: r.id, trigger: r.when, ...(r.when === "shield-low" ? { basis: r.shieldBasis || "aggregate" } : {}),
        clocks: { at: clocks.at, flight: clocks.flight, capture: clocks.capture, response: clocks.responses.find(c => c.responseId === r.id) || null },
        value: resolved?.value ?? value, threshold: resolved?.threshold ?? threshold,
        met: resolved?.met ?? met, wouldFire: !last.schemaSuspension && !last.strikeSuspension &&
          !!(resolved ? resolved.orders : met && !gate), writes, preserves,
        ...(r.coldHunter ? { engagement: { eligible: !!resolved?.met,
          action: resolved?.orders ? resolved.fireEngage ? "engage" : "withhold" : "retain",
          reason: resolved?.predicate?.condition || resolved?.reason } } : {}),
        ...(strike ? { strike: { policy: Orders.strikePolicy(r), boundContactId: target?.id ?? candidate?.flight?.contactId ?? null,
          failures: last.strikeFailures || 0, suspension: last.strikeSuspension || null } } : {}),
        ...(work.length && (r.evasion || r.escape || r.cover?.withdrawal) ? { objectivePreview: {
          whileExtracting: r.whileExtracting || "depart", flight: holdSite || skipSite ? "hold-site" : "departure-if-authorized",
          couplingLost: holdSite || skipSite ? 0 : work.every(w => finite(w.coupling)) ? Math.max(...work.map(w => w.coupling)) : null,
          excavation: holdSite || skipSite ? "continues" : "pauses outside site geometry; progress retained",
          attendance: "Own work only; future contest, other workers and safety overrides are not guaranteed." } } : {}),
        cooldown, cooldownSeconds: r.evasion?.cooldown ?? r[kind(r)]?.cooldown ?? r.rearm?.cooldownSeconds ?? null,
        remaining, lastAt: last.triggeredAt ?? last.at ?? null, lastOutcome: last.outcome || (last.at !== undefined ? "applied" : null),
        lastSkip: last.lastSkip || null, writeEffect: last.effectiveTransition?.writeEffect || null,
        ...(last.schemaRecovery ? { schemaRecovery: copy(last.schemaRecovery) } : {}),
        ...(resolved?.skipped?.length ? { skipped: copy(resolved.skipped) } : {}),
        ...(resolved?.nearMisses?.length ? { nearMisses: copy(resolved.nearMisses),
          omittedNearMisses: resolved.omittedNearMisses } : {}),
        ...(resolved?.acquisition ? { acquisition: resolved.acquisition } : {}),
        ...(resolved?.predicate ? { predicate: resolved.predicate } : {}),
        ...(r.launch ? { forecast: launchForecast(r, packet, resolved, review) } : {}),
        ...(review.responses?.[r.id]?.predicateTrace ? { trace: copy(review.responses[r.id].predicateTrace) } : {}),
        ...(gate ? { reason: gate } : {}), ...(resolved?.recovery ? { recovery: resolved.recovery } : {}),
        ...(resolved?.orders ? { orders: resolved.orders, physicalValidation: "rechecked-at-application" } : {}) };
    });
  }
  function card(program, packet, review, Orders) {
    const rows = rehearsal(program, packet, review, Orders);
    const cached = packet.own.captainClocks || packet.own.captain?.clocks;
    const clocks = cached?.at === packet.time ? cached : Orders.clocks(packet.own, packet.time, program, review, packet.public?.rules);
    const out = { ship: packet.own.id, preset: program?.preset || null,
      clocks: { at: clocks.at, legStartedAt: clocks.flight.startedAt, deadlineAt: clocks.flight.deadlineAt,
        inspect: "officers trace" },
      parameters: copy(program?.presetParameters || {}),
      last: rows.filter(r => r.lastAt !== null).sort((a, b) => b.lastAt - a.lastAt).slice(0, 1)
        .map(r => ({ at: r.lastAt, responseId: r.id, outcome: r.lastOutcome, writeEffect: r.writeEffect })),
      lastSkip: rows.map(r => r.lastSkip).filter(Boolean).sort((a, b) => b.at - a.at)[0] || null,
      columns: ["id", "trigger:value/threshold", "now", "writes", "preserves", "cooldownLeft/configured", "left", "last"],
      rows: rows.map(r => [r.id, `${r.trigger}${r.basis ? `(${r.basis})` : ""}:${formatScalar(r.value)}/${formatScalar(r.threshold)}`,
        r.wouldFire ? "fire" : r.reason || r.predicate?.condition || (r.met ? "met" : "not-met"), r.writes, r.preserves,
        [r.cooldown, r.cooldownSeconds], r.remaining, [r.lastAt, r.lastOutcome, r.writeEffect]]),
      omitted: 0, detail: "policy-detail", rehearsal: "rehearsal" };
    while (out.rows.length && byteSize(out) > 1800) { out.rows.pop(); out.omitted++; }
    for (const name of Object.keys(out.parameters).reverse()) if (byteSize(out) > 1800) {
      delete out.parameters[name]; out.omittedParameters = (out.omittedParameters || 0) + 1;
    }
    return out;
  }
  const patternDispatch = (w, S, at, fleetSettled) => w.patterns ?
    PatternLinksMod.prepare(w, S, at, fleetSettled) : undefined;
  return { kinds, kind, cueKinds, validate, plan, trace, rehearsal, card, capturing, beam, cueDirection, acquisition, payloadThreats, payloadDefaults, payloadThreshold, explicitLaserTargets, sensorOrders, patternDispatch, cargoSlots, escaping, pickupPending };
});
