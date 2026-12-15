(function (root, factory) {
  const isNode = typeof module === "object" && module.exports;
  const api = factory(
    isNode ? require("./captain-schema.js") : root.CbeamsCaptainSchema,
    isNode ? require("./captain-reflexes.js") : root.CbeamsCaptainReflexes,
    isNode ? require("./spectral-law.js") : root.SpectralLaw,
    isNode ? require("./play-commands-core.js") : (root.CbeamsPlayCommandsCore || root.CbeamsPlayCommands),
    isNode ? require("./captain-doctrine.cjs") : null,
    isNode ? require("./captain-safety.js") : null,
    isNode ? require("./mission-ledger.cjs") : null,
    isNode ? require("./system-primitives.js") : null
  );
  if (isNode) module.exports = api;
  else root.CbeamsCaptainOrders = api;
})(typeof globalThis === "object" ? globalThis : this, function (CaptainSchema, CaptainReflexesMod, SpectralLawMod, PlayCommandsCoreMod, CaptainDoctrineMod, CaptainSafetyMod, MissionLedgerMod, SystemPrimitivesMod) {
  "use strict";
  const { presets, deterministicPresets, quickPresets, addOnPresets, presetOrders, presetParams, reflexOrders,
    defaultOrders, holdOrders, defaultCaptainOrders, tacticalBriefing, standingOrders, components,
    deterministicOrders, deterministicProgram, watchDecisionSeconds, defaultProgram, programRouting, needsCompile, programClass, doctrineSummaries } = CaptainSchema;
  const copy = v => {
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(copy);
    const out = {};
    for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = copy(v[k]);
    return out;
  };
  const object = v => v && typeof v === "object" && !Array.isArray(v);
  function patternDoctrine(program, state, posture, at) {
    if (!posture) return state.linkPosture ? program.doctrine : state.active;
    return program.doctrines.some(d => d.id === posture) &&
      at >= state.switchedAt + (program.doctrineDwellSeconds ?? 30) ? posture : state.active;
  }
  const reflexEngine = () => CaptainReflexesMod || globalThis.CbeamsCaptainReflexes;
  const policyCard = (program, packet, review) => reflexEngine().card(program, packet, review, apiOrders());
  const rehearse = (program, packet, review) => reflexEngine().rehearsal(program, packet, review, apiOrders());
  const apiOrders = () => ({ shieldReserve, contactBandMatches, protectiveCoverage, coverOrders, responseOrders, refreshResponseReadiness,
    strikePolicy, strikeTarget, depletionGate, objectiveWork, returnLabel, clocks });
  function compactPolicyCard(program, context) {
    const cls = programClass(program, context), authority = program?.authority;
    const watch = cls.tier !== "hold" && !context?.deterministicOnly && program?.watch;
    const rules = program?.responses || [], names = [];
    for (const r of rules) {
      const label = r.when === "shield-low" ? `shield < ${Math.round(r.shieldBelow * 100)}%` :
        r.when === "damage" && r.minHpLoss ? `damage ≥ ${r.minHpLoss} HP` : r.when;
      if (!names.includes(label)) names.push(label);
    }
    const writes = new Set();
    for (const r of rules) {
      if (r.escape || r.evasion || r.orders?.flight || r.cover?.withdrawal || r.launch || r.pickupEscape?.allowFlightChange) writes.add("flight");
      for (const type of Object.keys(r.orders?.systems || {})) writes.add(type);
      if (r.cover || r.steadyShield || r.payloadDefense?.shield) writes.add("shield");
      if (r.ranging) writes.add("sensor cue");
      if (r.payloadDefense?.laser) writes.add("laser cue");
      if (Object.keys(r.orders?.moduleMissions || {}).length) writes.add("modules");
    }
    if (program?.doctrines?.length) writes.add("JS doctrine");
    if (watch) writes.add("MD-1 option");
    const compact = items => {
      const all = [...items];
      return all.slice(0, 4).join(", ") + (all.length > 4 ? ` +${all.length - 4}` : "");
    };
    const noReturn = rules.some(r => r.escape && !r.escape.return || r.evasion?.return === false ||
      r.pickupEscape?.allowFlightChange || r.cover?.withdrawal && !r.cover.resume);
    const doctrines = doctrineSummaries(program, context?.doctrineState);
    return { summary: cls.posture,
      ...(doctrines.length ? { doctrines } : {}),
      triggers: compact(names) || (watch || program?.doctrines?.length ? "installed conditions" :
        cls.exceptionFallback ? "material own-receiver exception" : "core safety"),
      actions: compact(writes) || (cls.exceptionFallback ? "defend or report" : "retain orders; core safety"),
      authority: cls.tier === "captain-default" && defaultProgram(program) ? "defensive systems; no flight" :
        [authority?.flightModes?.length ? `flight: ${compact(authority.flightModes)}` : "no flight",
          authority?.systems?.length ? compact(authority.systems) : null,
          authority?.moduleMissions ? "modules" : null].filter(Boolean).join("; "),
      reset: noReturn ? "departures require retask; temporary cues restore" :
        rules.some(r => r.evasion || r.escape?.return || r.cover?.resume) ? "resume saved flight if valid; newer orders win" :
          rules.some(r => r.revert || reflexEngine().kind(r)) ? "quiet/expiry restores prior fields; newer orders win" : "retain until retasked",
      lunaExceptions: cls.exceptionFallback };
  }
  function lastIntervention(ship, report) {
    const row = report?.captainActivity?.[ship.id]?.intervention;
    if (!row) return null;
    const owner = ship.flightOwner, recovery = owner?.id === "flight-recovery" || ship.flightRecovery || ship.captain?.flightRecovery;
    const flightOwner = recovery ? "recovery-hold" : !owner || owner.kind === "commander" ? "commander" :
      `captain:${owner.id || ship.id}`;
    const { flightChanged, ...summary } = row;
    return { ...summary, flightOwner,
      resumeStatus: recovery ? "manual-review-required" : flightOwner !== "commander" ?
        row.resumeStatus === "manual-review-required" ? row.resumeStatus : "held-by-captain" :
        flightChanged && row.resumeStatus === "held-by-captain" ? "commander-retasked" : row.resumeStatus };
  }
  function effectivePreview(program, ship, patch) {
    const conflicts = [], flightModes = program?.authority?.flightModes || [];
    const capture = ship.inventory?.some(m => m.hp > 0 && m.type === "capture");
    const standing = (system, field) => patch?.systems?.[system]?.[field] ??
      ship.captain?.fleetDirective?.systems?.[system]?.[field] ?? ship.systems?.[system]?.[field];
    const armedReflexes = (program?.responses || []).map(r => {
      const mode = r.pickupEscape ? "escape" : r.launch ? "strike" :
        r.escape || r.evasion || r.laneClearance || r.payloadDefense?.evade ||
          r.protectedTerminal?.allowFlightChange || r.fireQuality?.lateral ? "burn" :
        r.orders?.flight?.mode || r.cover?.withdrawal?.mode || (r.mutualAid ? "station" : null);
      const flightChanging = !!mode && flightModes.includes(mode) && departurePermission(program, r, ship).allowed;
      const shieldPosture = r.steadyShield?.posture;
      if (shieldPosture === "laser-sync") {
        if (standing("shield", "strategy") === "steady")
          conflicts.push({ id: r.id, field: "systems.shield.strategy", standing: "steady", reflex: "sync-open",
            effect: "A threat cue temporarily replaces steady shields with laser-synchronized shields.",
            recovery: "Keep the override, or choose a steady-shield response if steady protection must remain." });
        if (standing("laser", "enabled") === false)
          conflicts.push({ id: r.id, field: "systems.laser.enabled", standing: false, reflex: "sync-open",
            effect: "Shields will synchronize to lasers that are held. The reflex does not re-enable weapons.",
            recovery: "Keep weapons held and choose a steady-shield response if synchronization is not desired." });
      }
      return { id: r.id, trigger: r.when, flightChanging,
        return: !flightChanging ? null : r.evasion ? r.evasion.return !== false :
          !!(r.escape?.return || r.cover?.resume || r.cover?.return || r.payloadDefense?.evade && r.payloadDefense?.return ||
            r.laneClearance || r.protectedTerminal || r.fireQuality?.lateral || r.mutualAid) };
    });
    for (const name of ["withdraw-on-fire", "extractor-evac", "escape-on-pickup"]) {
      if (components(program).includes(name) && program.presetParameters?.[name]?.values?.allowFlightChange === false)
        conflicts.push({ id: name, field: "params.allowFlightChange", standing: false, reflex: "flight held",
          effect: `${capture ? "Capture hull keeps" : "Hull keeps"} its standing flight; this preset cannot depart.`,
          recovery: "Set allowFlightChange:true and validate only if you intend to delegate departure." });
    }
    return { effectivePreview: { armedReflexes }, conflicts };
  }
  const ESCAPE_BEARING_FRESH_SECONDS = 30, ESCAPE_CLOSING_TOLERANCE_KM = 50;
  const escapeEvents = ["shield-low", "shield-draining", "coverage-loss", "damage", "incoming-beams", "sustained-cover", "contact-band"];
  const shieldBases = ["aggregate", "weakest", "lowest", "facing", "any-facing"];
  const conditionTypes = ["hp-loss", "shield-below", "capability-lost", "cargo-picked-up", "cargo-lost",
    "flight-failed", "contact-within", "contact-at-site", "incoming-beams", "contact-band", "text"];
  const spectralLaw = () => SpectralLawMod || globalThis.SpectralLaw || null;
  const bandMatchEvidence = { confidence: 0, epoch: null };
  const contactBandFields = ["band", "minConfidence", "rangeKm", "maxAgeSeconds", "closing"];
  // Rules v18 receiver-local band evidence: delivered non-friendly contacts whose fused
  // band confidence (decayed by evidence age) reaches minConfidence. rangeKm and closing
  // need a ranged constant-velocity estimate; neither reveals hidden identity or truth.
  // `relaxed` holds ids already matched, which re-arm only outside a 20% hysteresis.
  function contactBandMatches(c, contacts, own, time, relaxed = null, firstOnly = false, ownerId) {
    const Law = spectralLaw(), ids = firstOnly ? null : [];
    if (!Law || !own) return firstOnly ? false : ids;
    for (const key in contacts) {
      const contact = contacts[key];
      if (contact.mergedInto || ownerId && contact.ownerId !== ownerId) continue;
      if (contact.kind === "friendly" || !contact.bands?.[c.band] || contact.layer !== undefined && contact.layer !== own.layer) continue;
      const loose = relaxed?.has(contact.id), evidence = Law.bandEvidence(contact.bands, c.band, time, undefined, bandMatchEvidence);
      const age = time - evidence.epoch;
      if (!(evidence.confidence >= c.minConfidence * (loose ? .8 : 1)) || !(age >= 0 && age <= c.maxAgeSeconds)) continue;
      if (c.rangeKm !== undefined || c.closing) {
        const poseAge = time - contact.epoch;
        if (contact.kind === "bearing" || !Number.isFinite(contact.x) || !Number.isFinite(contact.y) ||
            !Number.isFinite(contact.vx) || !Number.isFinite(contact.vy) || !Number.isFinite(poseAge) ||
            poseAge < 0 || poseAge > c.maxAgeSeconds) continue;
        const dx = contact.x + contact.vx * poseAge - own.x, dy = contact.y + contact.vy * poseAge - own.y;
        if (c.rangeKm !== undefined) {
          const sigma = Math.max(0, contact.positionSigma || 0) + Math.max(0, contact.velocitySigma || 0) * poseAge;
          if (Math.hypot(dx, dy) - sigma > c.rangeKm * (loose ? 1.2 : 1)) continue;
        }
        if (c.closing && !(dx * (contact.vx - (own.vx || 0)) + dy * (contact.vy - (own.vy || 0)) < 0)) continue;
      }
      if (firstOnly) return true;
      ids.push(contact.id);
    }
    return firstOnly ? false : ids.sort();
  }
  const systems = ["sensor", "laser", "shield", "deceiver"];
  let commandApi, actionFieldIndex;
  const commands = () => commandApi ||= PlayCommandsCoreMod || globalThis.CbeamsPlayCommandsCore || globalThis.CbeamsPlayCommands;
  const templateFields = () => actionFieldIndex ||= Object.fromEntries([...new Set(commands().capability.templates.map(row => row.verb))]
    .map(verb => [verb, [...new Set(commands().capability.templates.filter(row => row.verb === verb)
      .flatMap(row => Object.keys(row.schema.properties).filter(key => key !== "verb")))]]));
  const modes = ["coast", "burn", "escape", "evasive", "orbit", "waypoint", "station", "intercept", "strike",
    "rendezvous", "translate", "crash-translate", "breach-intercept", "capture", "sequence"];
  function invalid(path, message, shipId) {
    const recovery = "Edit this field with set_captain_orders (inspect officers for the program and ship resources for live hardware), then validate_draft and seal_draft.";
    throw Object.assign(new Error(message), { code: "CAPTAIN_PROGRAM", field: path, recovery,
      issues: [{ code: "CAPTAIN_PROGRAM", path, message, recovery, ...(shipId ? { shipId } : {}) }] });
  }
  function text(value, path, max) {
    if (typeof value !== "string" || !value.trim() || value.length > max)
      invalid(path, `Use nonblank text of at most ${max} characters.`);
  }
  function validateCondition(c, path) {
    if (!object(c) || !conditionTypes.includes(c.type)) invalid(path + ".type", `Choose ${conditionTypes.join(", ")}.`);
    const fields = { "hp-loss": ["amount", "fraction"], "shield-below": ["fraction", "basis"],
      "capability-lost": ["capability"], "contact-within": ["rangeKm", "maxAgeSeconds"],
      "contact-at-site": ["bodyId", "rangeKm", "seconds", "maxAgeSeconds"], "contact-band": contactBandFields, text: ["text"] }[c.type] || [];
    if (Object.keys(c).some(k => k !== "type" && !fields.includes(k))) invalid(path, "Unexpected wake-condition field.");
    const positive = k => { if (!Number.isFinite(c[k]) || c[k] <= 0) invalid(`${path}.${k}`, "Use a positive finite number."); };
    const fraction = () => { if (!Number.isFinite(c.fraction) || c.fraction <= 0 || c.fraction > 1)
      invalid(path + ".fraction", "Use a fraction in (0,1]."); };
    if (c.type === "hp-loss") {
      if ((c.amount === undefined) === (c.fraction === undefined)) invalid(path, "Specify exactly one of amount or fraction.");
      if (c.amount !== undefined) positive("amount"); else fraction();
    }
    if (c.type === "shield-below") {
      fraction();
      if (c.basis !== undefined && !shieldBases.includes(c.basis)) invalid(path + ".basis", `Choose ${shieldBases.join(" or ")}.`);
    }
    if (c.type === "capability-lost" && !["drive", "weapon", "sensor", "capture", "shield"].includes(c.capability))
      invalid(path + ".capability", "Choose drive, weapon, sensor, capture or shield.");
    if (["contact-within", "contact-at-site"].includes(c.type)) {
      positive("rangeKm");
      if (c.maxAgeSeconds !== undefined && (!Number.isFinite(c.maxAgeSeconds) || c.maxAgeSeconds < 0 || c.maxAgeSeconds > 600))
        invalid(path + ".maxAgeSeconds", "Use 0–600 seconds (default 30).");
    }
    if (c.type === "contact-at-site") { text(c.bodyId, path + ".bodyId", 100); positive("seconds"); }
    if (c.type === "contact-band") {
      const Law = spectralLaw();
      if (!Law || Law.bandOf(c.band) < 0) invalid(path + ".band", `Choose a module band: ${(Law?.BANDS || []).join(", ")}.`);
      if (!Number.isFinite(c.minConfidence) || c.minConfidence <= 0 || c.minConfidence > 1)
        invalid(path + ".minConfidence", "Use a band confidence in (0,1]; .5 is the presence threshold.");
      if (!Number.isFinite(c.maxAgeSeconds) || c.maxAgeSeconds < 0 || c.maxAgeSeconds > 600)
        invalid(path + ".maxAgeSeconds", "Use 0–600 seconds of band-evidence age.");
      if (c.rangeKm !== undefined) positive("rangeKm");
      if (c.closing !== undefined && typeof c.closing !== "boolean") invalid(path + ".closing", "closing must be boolean.");
    }
    if (c.type === "text") text(c.text, path + ".text", 1000);
  }
  const optionKinds = Object.freeze(["action", "change", "doctrine"]);
  const axisPattern = new RegExp(CaptainSchema.watchAxisPattern);
  function validateWatch(watch) {
    if (watch.decisionSeconds !== undefined &&
        !(Number.isFinite(watch.decisionSeconds) && watch.decisionSeconds >= 15 && watch.decisionSeconds <= 600))
      invalid("watch.decisionSeconds", "Use 15–600 seconds.");
    const { reserveDecisions = CaptainSchema.DEFAULT_MD1_RESERVE, reserveSignals } = watch;
    if (!Number.isInteger(reserveDecisions) || reserveDecisions < 0 || reserveDecisions > 10)
      invalid("watch.reserveDecisions", "Use an integer from 0 to 10.");
    if (reserveSignals !== undefined) {
      if (!Array.isArray(reserveSignals) || reserveSignals.length > 16 ||
          new Set(reserveSignals).size !== reserveSignals.length ||
          [...reserveSignals].some(signal => !CaptainSchema.MD1_RESERVE_SIGNALS.includes(signal)))
        invalid("watch.reserveSignals", `Use up to 16 distinct signals from: ${CaptainSchema.MD1_RESERVE_SIGNALS.join(", ")}.`);
      if (reserveDecisions > 0 && !reserveSignals.length)
        invalid("watch.reserveSignals", "Choose at least one reserve signal or set watch.reserveDecisions to 0.");
    }
    if (watch.points !== undefined) {
      if (!Array.isArray(watch.points) || watch.points.length > 16) invalid("watch.points", "Use at most 16 named points.");
      const ids = new Set();
      for (const [i, p] of watch.points.entries()) {
        const path = `watch.points[${i}]`;
        if (!object(p) || typeof p.id !== "string" || !p.id || ids.has(p.id) || typeof p.name !== "string" ||
            ![0, 1, 2].includes(p.layer) || ["x", "y", "vx", "vy"].some(k => !Number.isFinite(p[k])))
          invalid(path, "Use a distinct id, name, layer (0,1,2), and finite x,y,vx,vy.");
        ids.add(p.id);
      }
    }
    for (const [field, entries] of [["options", watch.options || []], ["wakeWhen", watch.wakeWhen || []]]) {
      if (!Array.isArray(entries) || entries.length > 16) invalid("watch." + field, "Use at most 16 entries.");
      const ids = new Set(["continue", "captain", "wake-captain", "escalate"]);
      for (const [i, entry] of entries.entries()) {
        const path = `watch.${field}[${i}]`;
        if (!object(entry) || typeof entry.id !== "string" || !/^[a-z][a-z0-9:_-]{0,63}$/.test(entry.id) || ids.has(entry.id))
          invalid(path + ".id", "Use a distinct short ID; continue, captain, wake-captain and escalate are reserved.");
        ids.add(entry.id);
        const allowed = field === "options" ? ["id", "axis", "label", "chooseWhen", "change", "action", "doctrine", "precondition"] : ["id", "condition", "authority"];
        if (Object.keys(entry).some(k => !allowed.includes(k))) invalid(path, "Unexpected standing-order field.");
        if (field === "options") {
          if (entry.axis !== undefined && (typeof entry.axis !== "string" ||
              !axisPattern.test(entry.axis) ||
              ["escalate", "constructor", "prototype"].includes(entry.axis) || /^wake-\d+$/.test(entry.axis)))
            invalid(path + ".axis", "Use a lowercase question identifier of 1–24 characters; escalation and wake question IDs are reserved.");
          text(entry.label, path + ".label", 100); text(entry.chooseWhen, path + ".chooseWhen", 1000);
          if (entry.precondition !== undefined) {
            if (!["contact-within", "incoming-beams", "contact-band"].includes(entry.precondition?.type))
              invalid(path + ".precondition", "Use contact-within with rangeKm, incoming-beams, or contact-band.");
            validateCondition(entry.precondition, path + ".precondition");
          }
          if (optionKinds.filter(k => entry[k] !== undefined).length !== 1)
            invalid(path, "Supply exactly one action, concrete change, or installed named doctrine.");
          if (entry.doctrine !== undefined) { text(entry.doctrine, path + ".doctrine", 48); continue; }
          if (entry.action !== undefined) validateAction(entry.action, path + ".action");
          else if (!object(entry.change) || !Object.keys(entry.change).length || entry.change.captain !== undefined)
            invalid(path + ".change", "Supply a concrete flight, systems, moduleMissions or message patch, not another captain program.");
        } else validateCondition(entry.condition, path + ".condition");
      }
    }
    if (CaptainSchema.watchAxes(watch).length > 6) invalid("watch.options", "Use at most six decision axes per watch, including generated verbs.");
  }
  function tacticalOptions(ship, { prefix, systems: permitted = [], evade = false, target = false } = {}) {
    const options = [], has = type => (ship.inventory || []).some(m => m.type === type && m.hp > 0);
    const add = (axis, name, label, chooseWhen, patch) =>
      options.push({ id: `${prefix}-${name}`, axis, label, chooseWhen, ...patch });
    if (has("shield") && permitted.includes("shield")) {
      add("shield", "face-fire", "Face received fire", "fresh own receipts identify the bearing and facing helps the mission",
        { action: { verb: "point", system: "shield", target: "bearing:incoming" } });
      add("shield", "steady", has("laser") ? "Laser-synced shields" : "Steady shields",
        "sustained exposure warrants keeping shields enabled",
        { change: { systems: { shield: defensiveShield({}, ship) } } });
    }
    if (has("sensor") && permitted.includes("sensor")) {
      add("sensor", "passive", "Listen passively", "extra emissions would expose this hull without useful new evidence",
        { change: { systems: { sensor: { mode: "fixed", width: Math.PI * 2, active: false, targetId: null } } } });
      add("sensor", "cue-fire", "Cue active ranging", "the value of ranging along the received bearing justifies emissions",
        { action: { verb: "sensor", mode: "track", target: "bearing:incoming", active: true } });
    }
    if (has("deceiver") && permitted.includes("deceiver"))
      add("ew", "conceal", "Conceal this hull", "limiting signature is more useful than current electronic activity",
        { change: { systems: { deceiver: { mode: "fixed", effect: "conceal", enabled: true, signalTargetId: ship.id } } } });
    if (has("laser") && permitted.includes("laser")) {
      add("posture", "hold-fire", "Hold lasers", "the commander delegates fire posture and firing would expose or compromise the mission",
        { action: { verb: "hold-fire" } });
      add("posture", "weapons-free", "Weapons free", "the need to hold fire has passed and lasers can resume at the standing priority",
        { action: { verb: "weapons-free" } });
      if (target) add("target", "nearest", "Prioritize nearest contact", "weapons are free and the nearest eligible delivered contact merits priority",
        { action: { verb: "point", system: "laser", target: "nearestContact" } });
    }
    if (evade && has("drive")) add("flight", "evade", "Evade received fire",
      "a forecast-clear retreat is worth interrupting the assigned flight and objective work",
      { action: { verb: "evade", from: "bearing:incoming", seconds: 10 } });
    return options;
  }
  function validateAction(a, path = "action") {
    const actionFields = templateFields();
    if (!object(a) || !Object.hasOwn(actionFields, a.verb)) invalid(path + ".verb", `Choose ${Object.keys(actionFields).join(", ")}.`);
    if (Object.keys(a).some(k => k !== "verb" && !actionFields[a.verb].includes(k))) invalid(path, "Unexpected action-template field.");
    const ref = (key, prefixes, literals = [], band = false) => {
      if (typeof a[key] === "string" && band && a[key].startsWith("nearestBand:")) {
        const Law = spectralLaw();
        if (!Law || Law.bandOf(a[key].slice(12)) < 0) invalid(`${path}.${key}`, `Use nearestBand:<${(Law?.BANDS || []).join("|")}>.`);
        return;
      }
      if (typeof a[key] !== "string" || !(literals.includes(a[key]) ||
          prefixes.some(p => a[key].startsWith(p + ":") && a[key].length > p.length + 1)))
        invalid(`${path}.${key}`, `Use ${[...literals, ...prefixes.map(p => p + ":<id>"), ...(band ? ["nearestBand:<module kind>"] : [])].join(" | ")}.`);
    };
    for (const key of ["seconds", "period", "rangeKm", "horizon", "altitude"]) if (a[key] !== undefined &&
        (!Number.isFinite(a[key]) || a[key] <= 0 || a[key] > (key === "seconds" || key === "horizon" ? 600 : 1000000)))
      invalid(`${path}.${key}`, "Use a positive finite value within the action's range (seconds/horizon ≤600).");
    if (a.verb === "evade") ref("from", ["contact"], ["nearestContact", "bearing:incoming"], true);
    if (["break-off", "rendezvous"].includes(a.verb)) ref("to", ["point", "body"]);
    if (a.to?.startsWith("point:") && a.altitude !== undefined) invalid(path + ".altitude", "altitude applies only to body destinations.");
    if (a.verb === "resume-capture") ref("site", ["body"], ["current"]);
    if (a.verb === "weapons-free" && a.targets !== undefined) ref("targets", ["contact"], ["auto", "nearestContact"], true);
    if (["intercept", "tail"].includes(a.verb)) ref("target", ["contact"], ["nearestContact"], true);
    if (a.verb === "intercept") {
      if (a.profile !== undefined && !["rendezvous", "least-time", "combat-flyby"].includes(a.profile))
        invalid(path + ".profile", "Choose rendezvous, least-time or combat-flyby.");
      if (a.horizon !== undefined && (!a.profile || a.profile === "rendezvous"))
        invalid(path + ".horizon", "horizon requires an explicit least-time or combat-flyby profile.");
      if (a.profile === "combat-flyby" && (a.rangeKm ?? 100) > 2000)
        invalid(path + ".rangeKm", "combat-flyby range must be at most2000 km.");
    }
    if (a.verb === "point" || a.verb === "sensor" && a.mode === "track")
      ref("target", ["contact", "body"], a.verb === "point" ? ["bearing:incoming", "nearestContact"] : ["bearing:incoming"], true);
    if (a.verb === "point" && !systems.includes(a.system)) invalid(path + ".system", `Choose ${systems.join(", ")}.`);
    if (a.verb === "orbit") text(a.bodyId, path + ".bodyId", 100);
    if (["rejoin", "screen"].includes(a.verb)) text(a.ship, path + ".ship", 100);
    if (a.verb === "screen" && a.rangeKm === undefined) invalid(path + ".rangeKm", "Specify screening distance in km.");
    if (a.verb === "shield-schedule" && !["alternate-pairs", "all-on", "facing:incoming"].includes(a.preset))
      invalid(path + ".preset", "Choose alternate-pairs, all-on or facing:incoming.");
    if (a.verb === "shield-schedule" && a.period !== undefined && a.preset !== "alternate-pairs")
      invalid(path + ".period", "period requires alternate-pairs; omit it for steady all-on or facing:incoming shields.");
    if (a.verb === "sensor" && !["auto", "off", "fixed", "track"].includes(a.mode)) invalid(path + ".mode", "Choose auto, off, fixed or track.");
    if (a.verb === "sensor" && a.target !== undefined && a.mode !== "track")
      invalid(path + ".target", "target requires mode:'track'; use fixed with heading, auto, or off without a target.");
    if (a.verb === "sensor" && a.heading !== undefined && a.mode !== "fixed")
      invalid(path + ".heading", "heading requires mode:'fixed'; track uses target, auto chooses its heading, and off disables sensing.");
    if (a.active !== undefined && typeof a.active !== "boolean" || a.heading !== undefined && !Number.isFinite(a.heading))
      invalid(path, "active must be boolean and heading finite radians.");
  }
  function actionAuthority(a) {
    const result = { flightModes: [], systems: [] };
    for (const [action, kind] of commands().actionVariant(a)?.requires || []) {
      if (action === "flight") result.flightModes.push(kind);
      if (action === "system") result.systems.push(kind);
      if (action === "module") { result.moduleMissions = true; (result.moduleSystems ||= []).push(kind); }
    }
    return result;
  }
  function mergeAuthority(authority, extra) {
    for (const key of ["flightModes", "systems"]) for (const value of extra[key]) if (!authority[key].includes(value)) authority[key].push(value);
    for (const key of ["moduleMissions", "communicate", "separate", "dock", "amendOrders"]) if (extra[key]) authority[key] = true;
  }
  function union(authority, change) {
    const flight = change.flight;
    for (const f of flight ? [flight, ...(flight.legs || [])] : [])
      if (!authority.flightModes.includes(f.mode)) authority.flightModes.push(f.mode);
    for (const s of Object.keys(change.systems || {}))
      if (s !== "surfaceAvoidance" && !authority.systems.includes(s)) authority.systems.push(s);
    if (change.systems?.surfaceAvoidance === false) authority.surfaceAvoidance = true;
    if (change.moduleMissions || change.resetModuleMissions?.length) authority.moduleMissions = true;
    if (change.messages) authority.communicate = true;
    if (change.separations) authority.separate = true;
  }
  function permits(authority, action, kind) {
    return commands().permits(authority, action, kind);
  }
  function subset(a, parent) {
    return object(a) && Object.keys(a).every(k => ["flightModes", "systems", "moduleMissions", "moduleSystems", "communicate", "separate", "dock", "amendOrders", "evasion", "surfaceAvoidance"].includes(k)) &&
      Array.isArray(a.flightModes) && a.flightModes.every(m => parent.flightModes.includes(m)) &&
      Array.isArray(a.systems) && a.systems.every(s => parent.systems.includes(s)) &&
      (a.moduleSystems === undefined || Array.isArray(a.moduleSystems) &&
        a.moduleSystems.every(s => ["drive", ...systems, "capture", "warhead"].includes(s))) &&
      (!parent.moduleSystems || !a.moduleMissions || Array.isArray(a.moduleSystems) &&
        a.moduleSystems.every(s => parent.moduleSystems.includes(s))) &&
      (a.evasion === undefined || !evasionBudgetProblem(a.evasion)) &&
      (!parent.evasion || !a.flightModes.length || !!a.evasion &&
        Object.entries(commands().delegatedBounds(parent.evasion)).every(([k, limit]) => commands().fitsNumber(a.evasion[k], limit))) &&
      ["moduleMissions", "communicate", "separate", "dock", "amendOrders", "surfaceAvoidance"].every(k => a[k] === undefined || typeof a[k] === "boolean" && (!a[k] || parent[k]));
  }
  function intersect(a, b) {
    return { flightModes: a.flightModes.filter(m => b.flightModes.includes(m)),
      systems: a.systems.filter(s => b.systems.includes(s)),
      ...(a.surfaceAvoidance && b.surfaceAvoidance ? { surfaceAvoidance: true } : {}),
      ...(a.moduleSystems || b.moduleSystems ? { moduleSystems: (a.moduleSystems || b.moduleSystems)
        .filter(type => !a.moduleSystems || !b.moduleSystems || b.moduleSystems.includes(type)) } : {}),
      ...(a.evasion || b.evasion ? { evasion: Object.fromEntries(Object.keys(a.evasion || b.evasion)
        .map(k => [k, k === "minClearanceKm" ? Math.max(a.evasion?.[k] ?? 0, b.evasion?.[k] ?? 0) :
          Math.min(a.evasion?.[k] ?? Infinity, b.evasion?.[k] ?? Infinity)])) } : {}),
      ...Object.fromEntries(["moduleMissions", "communicate", "separate", "dock", "amendOrders"].map(k => [k, !!a[k] && !!b[k]])) };
  }
  function evasionBudgetProblem(budget, boundedReturn = false) {
    const { evasionBudget: { properties: limits, required }, fitsNumber } = commands();
    if (!object(budget) || Object.keys(budget).some(k => !limits[k])) return "Use a finite evasion budget.";
    for (const [field, limit] of Object.entries(limits))
      if ((boundedReturn || required.includes(field) || budget[field] !== undefined) && !fitsNumber(budget[field], limit))
        return `${field} requires ${limit.minimum}–${limit.maximum}.`;
    return null;
  }
  function mutualAidProblem(config) {
    const limits = { maxDetourKm: [1, 100000], maxAwaySeconds: [10, 600],
      minClearanceKm: [0, 10000], maxPower: [.01, 1] };
    if (!object(config) || Object.keys(config).some(k => ![...Object.keys(limits), "emergencyPower", "abandonCapture"].includes(k)))
      return "Use only maxDetourKm, maxAwaySeconds, minClearanceKm, maxPower, emergencyPower and abandonCapture.";
    for (const [k, [min, max]] of Object.entries(limits))
      if (!Number.isFinite(config[k]) || config[k] < min || config[k] > max) return `${k} must be ${min}–${max}.`;
    for (const k of ["emergencyPower", "abandonCapture"]) if (typeof config[k] !== "boolean") return `${k} must be boolean.`;
    return null;
  }
  function objectiveWork(own, at) {
    const capture = (own.inventory || []).filter(m => m.hp > 0 && m.type === "capture");
    if (Array.isArray(own.inventory) && !capture.length) return [];
    const work = new Map();
    const clock = own.captainClocks || own.captain?.clocks;
    const projected = Number.isFinite(at) && clock?.at === at ? clock.capture || [] : [];
    const states = [...capture.filter(m => m.captureState?.extraction?.bodyId)
      .map(m => ({ ...m.captureState.extraction, moduleId: m.id })),
      ...projected.filter(x => x.moduleId && capture.some(m => m.id === x.moduleId))];
    const covered = new Set(states.map(x => x.moduleId));
    for (const x of [...projected.filter(x => !x.moduleId), own.extraction])
      if (x?.bodyId && !states.some(s => s.bodyId === x.bodyId) &&
          (!Array.isArray(own.inventory) || capture.some(m => !covered.has(m.id))))
        states.push(x);
    const remaining = x => [x.excavation, x.requiredExcavation, x.coupling, x.requiredCoupling].every(Number.isFinite) ?
      Math.max(0, x.requiredExcavation - x.excavation) + Math.max(0, x.requiredCoupling - x.coupling) : null;
    for (const x of states)
      if (x?.bodyId && !x.complete) {
        const previous = work.get(x.bodyId);
        if (!previous) work.set(x.bodyId, { ...copy(x), remainingWorkSeconds: remaining(x) });
        else work.set(x.bodyId, { ...copy(x.active && !previous.active ? x : previous),
          active: !!(x.active || previous.active), blockedByOpposing: !!(x.blockedByOpposing || previous.blockedByOpposing),
          coupling: [x.coupling, previous.coupling].every(Number.isFinite) ? Math.max(x.coupling, previous.coupling) : null,
          remainingWorkSeconds: [remaining(x), previous.remainingWorkSeconds].every(Number.isFinite) ?
            Math.max(remaining(x), previous.remainingWorkSeconds) : null });
      }
    return [...work.values()];
  }
  function departurePermission(program, response, ship) {
    const capture = (ship.inventory || []).some(m => m.hp > 0 && m.type === "capture");
    if (response.evasion) return { source: response.evasion.allowFlightChange ? "explicit" : "default",
      allowed: !capture || response.evasion.allowFlightChange === true, required: capture };
    const kind = reflexEngine().kind(response), config = kind && response[kind];
    if (config && Object.hasOwn(config, "allowFlightChange"))
      return { source: config.allowFlightChange ? "explicit" : "default", allowed: config.allowFlightChange === true, required: true };
    const source = program.entrySources?.responses?.[response.id];
    if (source?.startsWith("preset:") && (response.escape || response.cover?.withdrawal)) {
      const params = program.presetParameters?.[source.slice(7)]?.values;
      return { source: params?.allowFlightChange === true ? "explicit" : "default",
        allowed: !capture || params?.allowFlightChange === true, required: capture };
    }
    return { source: "explicit-response", allowed: true, required: capture };
  }
  function projectAuthority(program, ship) {
    const live = (ship.inventory || []).filter(m => m.hp > 0), has = type => live.some(m => m.type === type);
    const next = copy(program), before = next.authority;
    const supported = mode => mode === "coast" || has("drive") &&
      (mode !== "capture" || has("capture")) && (mode !== "strike" || has("warhead"));
    const removedModes = before.flightModes.filter(mode => !supported(mode));
    const removedSystems = before.systems.filter(type => !has(type));
    next.authority = { ...before, flightModes: before.flightModes.filter(supported), systems: before.systems.filter(has),
      ...(before.moduleSystems ? { moduleSystems: before.moduleSystems.filter(has) } : {}) };
    const removedEntries = [];
    const keep = (entry, field) => {
      const required = { flightModes: [], systems: [] };
      if (entry.action) mergeAuthority(required, actionAuthority(entry.action));
      else union(required, entry.orders || entry.change || {});
      const mode = entry.mutualAid ? "station" : entry.pickupEscape?.allowFlightChange ? "escape" :
        entry.evasion || entry.escape ? "burn" : entry.cover?.withdrawal?.mode;
      if (mode) required.flightModes.push(mode);
      if (required.moduleMissions) required.moduleSystems = entry.action ? required.systems.slice() :
        [...new Set([...(entry.orders || entry.change)?.resetModuleMissions || [],
          ...Object.keys((entry.orders || entry.change)?.moduleMissions || {})
            .map(id => live.find(m => m.id === id)?.type).filter(Boolean)])];
      if (required.flightModes.length && next.authority.evasion) required.evasion = copy(next.authority.evasion);
      try {
        if (!subset(required, next.authority))
          invalid("authority", "Inherited entry exceeds the surviving hull's authority.", ship.id);
        validateHardware({ ...next, responses: field === "responses" ? [entry] : [],
          watch: field === "options" ? { options: [entry] } : undefined }, ship);
        return true;
      } catch (error) {
        if (error.code !== "CAPTAIN_PROGRAM") throw error;
        const missing = error.missingHardware ||
          (required.flightModes.some(mode => mode !== "coast") && !has("drive") ? "drive" :
            required.systems.find(type => !has(type)));
        removedEntries.push({ id: entry.id, kind: field, reason: missing ?
          `no-live-${missing}` : `unsupported:${error.field || "authority"}`,
          message: error.message.slice(0, 180) });
        return false;
      }
    };
    next.responses = next.responses.filter(entry => keep(entry, "responses"));
    if (next.watch) next.watch.options = (next.watch.options || []).filter(entry => keep(entry, "options"));
    const changed = removedModes.length > 0 || removedSystems.length > 0 || removedEntries.length > 0;
    if (changed) { delete next.compiled; next.authoritySource = "topology-inherited"; }
    return { program: next, changed, removedModes, removedSystems, removedEntries };
  }
  function missingHardware(ship, path, type) {
    try { invalid(path, `${ship.id} needs operational ${type} hardware for this authority or option.`, ship.id); }
    catch (error) { error.missingHardware = type; error.issues[0].missingHardware = type; throw error; }
  }
  function validateOperationalResponse(response, authority, ship, path,
    has = type => ship.inventory?.some(m => m.type === type && m.hp > 0)) {
    const dynamic = reflexEngine().kind(response);
    if (dynamic === "protectedTerminal") {
      for (const type of ["drive", "warhead", "deceiver"]) if (!has(type)) missingHardware(ship, `${path}.${dynamic}`, type);
      if (!commands().permittedResponse(authority, dynamic, undefined, systems.filter(has)))
        invalid(`${path}.${dynamic}`, "protected-terminal needs burn, moduleMissions and authority over all operational systems to keep emissions cold.", ship.id);
      if (has("capture") && !response.protectedTerminal.allowFlightChange)
        invalid(`${path}.${dynamic}.allowFlightChange`, "Capture hardware requires explicit departure permission.", ship.id);
    } else if (dynamic === "payloadDefense" || dynamic === "steadyShield") {
      const c = response[dynamic], uses = dynamic === "steadyShield" ? ["shield"] :
        commands().capability.responses.payloadDefense.operationalOperands.filter(type => c[type] && has(type));
      if (dynamic === "steadyShield" && !c.posture && !c.facingOnly && has("laser"))
        invalid(`${path}.${dynamic}`, `${ship.id} has a live laser; use hold-site or payload-defense for armed hulls.`, ship.id);
      if (dynamic === "steadyShield" && !has("shield")) missingHardware(ship, `${path}.${dynamic}`, "shield");
      if (dynamic === "payloadDefense" && c.evade && !has("drive")) missingHardware(ship, `${path}.${dynamic}.evade`, "drive");
      if (dynamic === "payloadDefense" && c.return?.shieldAtLeast !== undefined && !has("shield"))
        missingHardware(ship, `${path}.${dynamic}.return.shieldAtLeast`, "shield");
      if (dynamic === "payloadDefense" && !uses.length && !c.evade) missingHardware(ship, `${path}.${dynamic}`, c.laser ? "laser" : "shield");
      if (!commands().permittedResponse(authority, dynamic) ||
          dynamic === "steadyShield" && c.facingOnly && !commands().permittedResponse(authority, dynamic, "facingOnly") ||
          dynamic === "payloadDefense" && [...uses, ...(c.evade ? ["evade"] : [])]
            .some(operand => !commands().permittedResponse(authority, dynamic, operand)))
        invalid(`${path}.${dynamic}`, `${dynamic} exceeds the delegated authority (needs ${[...uses, ...(c.evade ? ["burn"] : [])].join(", ")}).`, ship.id);
    } else return false;
    return true;
  }
  function validateHardware(program, ship) {
    const live = (ship.inventory || []).filter(m => m.hp > 0), has = type => live.some(m => m.type === type);
    const reject = (path, type) => missingHardware(ship, path, type);
    if (program.authority.flightModes.some(m => m !== "coast") && !has("drive")) reject("authority.flightModes", "drive");
    for (const type of program.authority.systems) if (!has(type)) reject("authority.systems", type);
    if (program.authority.flightModes.includes("capture") && !has("capture")) reject("authority.flightModes", "capture");
    if (program.authority.flightModes.includes("strike") && !has("warhead")) reject("authority.flightModes", "warhead");
    for (const [i, response] of (program.responses || []).entries()) {
      for (const id of Object.keys(response.orders?.moduleMissions || {}))
        if (!live.some(m => m.id === id))
          invalid(`responses[${i}].orders.moduleMissions.${id}`, "Choose an operational owned module ID.", ship.id);
      const permitted = program.authority.moduleSystems;
      if (permitted && (Object.keys(response.orders?.moduleMissions || {}).some(id => {
        const m = live.find(m => m.id === id);
        return m && !permitted.includes(m.type);
      }) || (response.orders?.resetModuleMissions || []).some(type => !permitted.includes(type))))
        invalid(`responses[${i}].orders`, "Module writes exceed authority.moduleSystems; grant that type or remove the module write.", ship.id);
      if (response.shieldFacing === "incoming" && !commands().permittedResponse(program.authority, "shieldFacing", "incoming") ||
          response.cover && !commands().permittedResponse(program.authority, "cover"))
        invalid("authority", "Incoming shield facing/cover requires shield and moduleMissions authority; grant both, or use hold-site with params.facing:'keep'.", ship.id);
      const dynamic = reflexEngine().kind(response);
      if (dynamic) {
        reflexEngine().validate(response, `responses[${i}]`);
        if (dynamic === "pickupEscape") {
          for (const type of ["drive", "capture"]) if (!has(type)) reject(`responses[${i}].pickupEscape`, type);
          if (response.pickupEscape.allowFlightChange && !commands().permittedResponse(program.authority, dynamic))
            invalid("authority.flightModes", "escape-on-pickup requires escape authority when enabled.", ship.id);
          continue;
        }
        if (dynamic === "fireQuality" || dynamic === "coldHunter") {
          const c = response[dynamic];
          if (c.lateral && !has("drive")) reject(`responses[${i}].fireQuality.lateral`, "drive");
          for (const [ids, type] of [[c.moduleIds, "laser"], [c.sensorModuleIds || [], "sensor"]])
            for (const id of ids) if (!live.some(m => m.id === id && m.type === type))
              reject(`responses[${i}].${dynamic}.${type === "laser" ? "moduleIds" : "sensorModuleIds"}`, type);
          const uses = ["laser", ...(c.sensorModuleIds?.length ? ["sensor"] : [])];
          if (!commands().permittedResponse(program.authority, dynamic) ||
              c.sensorModuleIds?.length && !commands().permittedResponse(program.authority, dynamic, "sensorModuleIds") ||
              c.lateral && !commands().permittedResponse(program.authority, dynamic, "lateral"))
            invalid("authority", `${dynamic} needs named module authority for ${uses.join(", ")}${c.lateral ? " and burn" : ""}.`, ship.id);
          continue;
        }
        if (validateOperationalResponse(response, program.authority, ship, `responses[${i}]`, has)) continue;
        const type = dynamic === "ranging" ? "sensor" : "drive";
        if (dynamic === "ranging" && response.ranging.groupIds?.some(id =>
            !(ship.systems?.sensor?.groups || [{ id: "sensor-all" }]).some(g => g.id === id)))
          invalid(`responses[${i}].ranging.groupIds`, "Name installed own sensor groups; inspect captain-timeline and re-author the scoped routing after regroup.", ship.id);
        if (!has(type)) reject(`responses[${i}].${dynamic}`, type);
        if (dynamic === "laneClearance" && !has("laser")) reject(`responses[${i}].${dynamic}`, "laser");
        if (dynamic === "launch" && !has("warhead")) reject(`responses[${i}].${dynamic}`, "warhead");
        if (!commands().permittedResponse(program.authority, dynamic))
          invalid("authority", `${dynamic} exceeds the delegated authority.`, ship.id);
      }
      if (response.evasion) {
        validateEvasion(response, `responses[${i}].evasion`);
        if (!has("drive")) reject(`responses[${i}].evasion`, "drive");
        if (!commands().permittedResponse(program.authority, "evasion"))
          invalid("authority.flightModes", "Lateral evasion requires burn authority; add burn or remove evasion.", ship.id);
        if (has("capture") && response.evasion.allowFlightChange !== true)
          invalid(`responses[${i}].evasion.allowFlightChange`,
            "Objective hardware requires allowFlightChange:true to permit site departure; otherwise use hold-site with shields.", ship.id);
        if (response.evasion.budget && !subset({ flightModes: ["burn"], systems: [],
          evasion: response.evasion.budget }, program.authority))
          invalid("authority.evasion", "The bounded response exceeds authority.evasion. Narrow params.budget or explicitly delegate the named limits; a response cannot expand authority.", ship.id);
      }
      if (response.rearm?.shieldAtLeast !== undefined && !has("shield")) reject(`responses[${i}].rearm.shieldAtLeast`, "shield");
    }
    for (const [i, option] of (program.watch?.options || []).entries()) {
      if (option.action?.verb === "abandon-capture" && !has("capture")) reject(`watch.options[${i}].action`, "capture");
      if (option.action?.verb === "shield-schedule" && option.action.preset === "alternate-pairs" &&
          live.filter(m => m.type === "shield").length < 2)
        invalid(`watch.options[${i}].action`, "alternate-pairs requires at least two operational shields.", ship.id);
      if (option.action || option.doctrine !== undefined) continue;
      for (const [id, mission] of Object.entries(option.change.moduleMissions || {})) {
        const module = live.find(m => m.id === id);
        if (!module) invalid(`watch.options[${i}].change.moduleMissions.${id}`, "Choose an operational owned module ID.", ship.id);
        if (program.authority.moduleSystems && !program.authority.moduleSystems.includes(module.type))
          invalid(`watch.options[${i}].change.moduleMissions.${id}`, "This module type exceeds authority.moduleSystems; grant that type or remove the write.", ship.id);
        if (mission?.mode === "capture" && module.type !== "capture") reject(`watch.options[${i}].change.moduleMissions.${id}`, "capture");
      }
      if (program.authority.moduleSystems && (option.change.resetModuleMissions || []).some(type =>
        !program.authority.moduleSystems.includes(type)))
        invalid(`watch.options[${i}].change.resetModuleMissions`, "This module type exceeds authority.moduleSystems; grant that type or remove the reset.", ship.id);
    }
    return program;
  }
  // Every parameter error lists the preset's accepted params with types, defaults and inference.
  function presetUsage(name) {
    if (!presets.includes(name)) return null;
    if (name === "withdraw-on-fire") return `withdraw-on-fire params (optional): minHpLoss (default .01 HP), shieldFraction (0–1, exclusive of zero), shieldBasis (aggregate or any-facing), evadeSeconds (10–180, default 60), allowFlightChange, whileExtracting (only, never, any), return and shield. ${presetInference[name]}`;
    if (name === "escape-on-pickup") return `escape-on-pickup params (optional): heading (finite radians; auto by default) and allowFlightChange (default true). ${presetInference[name]}`;
    if (name === "extractor-evac") return "extractor-evac params: allowFlightChange:boolean (default false); delegate a body-clear emergency burn on active capture below 10% aggregate shield reserve or new internal damage.";
    if (name === "armed-escort") return "armed-escort takes no params; active sensor posture and timing are preserved during a temporary re-cue.";
    if (name === "mutual-aid") return "mutual-aid params: maxDetourKm:1–100000km(default2000), maxAwaySeconds:10–600s(default180), minClearanceKm:0–10000km(default2), maxPower:.01–1(default1), emergencyPower:boolean(defaultfalse), abandonCapture:boolean(defaultfalse). Away ends at docking; includes ordinary 10s dwell. Requires live drives. Own-telemetry distress and a delivered assignment are required; exact allied navigation alone never proves drive loss.";
    if (name === "fire-quality" || name === "cold-hunter") return `${name} params: ${presetParams(name).join(", ")}. Requires ` +
      (name === "fire-quality" ? "actions,probabilityFloor,belowSeconds" : "isolationKm,maxSigmaKm,rangeKm,minClosingKmS") +
      ". moduleIds default to current live lasers, captured at install. maxAgeSeconds:8,cooldown:30,maxCount:3. " +
      "fire-quality defaults duration:10,maxGapSeconds:2,width:.2; " +
      "range needs explicit sensorModuleIds; lateral needs {side:-1|1,power:.01–1,seconds:1–10,maxDisplacementKm:(0,100]}; ally-fix needs allyIds. " +
      "cold-hunter defaults allowSingleContact:false; named sensorModuleIds stay passive until actual own first fire, never auto-active.";
    const docs = { ...presetParamDocs,
      withdrawal: "withdrawal:{shieldBelow:(0,1],shieldBasis:aggregate|weakest|lowest|facing,alternatives:[{from:bearing:incoming|nearestContact,offset?,seconds:1–30}|{to:'body:ID',altitude?}],return:{quietSeconds:5–600,maxAwaySeconds:30–1800,...objectiveLimits}} hold-site opt-in only; explicit threshold/basis, 1–4 authored alternatives and finite return required. First response; one burn, re-arms after reserve recovers. Unnamed tasks stay unchanged. Excavation kept, unfinished coupling restarts on departure. No survival guarantee.",
      ...(name === "evade-on-fire" ? {
      direction: "direction:lateral (default) or away", return: "return:boolean (default true); false never resumes saved flight",
    } : name === "evade-and-return" ? {
      trigger: "trigger:incoming-beams|damage|shield-low|contact-band (required); own received light/damage or delivered contact evidence only",
      contactBand: "contactBand:{band,minConfidence,maxAgeSeconds,rangeKm?,closing?} required only for trigger:contact-band",
      budget: "budget:{maxBurnSeconds:1–30,maxPower:.01–1,maxAwaySeconds:30–600,maxDisplacementKm:.01–100000,maxHeat:0–10,minClearanceKm:0–100000,maxCouplingLossSeconds:0–3600,maxObjectiveDelaySeconds:0–86400} all required; displacement from the unmodified route, heat in emergency-thrust minutes, clearance above public surfaces including hull radius; forecast admission, not survival",
      duration: "duration:1–30s rated departure (default min(8,budget.maxBurnSeconds)); then immediately attempt the saved site/route",
      power: "power:.01–1 (default budget.maxPower)", cooldown: "cooldown:1–600s (default30)",
      maxCount: "maxCount:integer1–16 (default3)",
    } : name === "clear-fire-lane" ? {
      power: "power:.01–1 rated drive fraction (default .5)",
      allowFlightChange: "allowFlightChange:boolean (default true without capture hardware, false with it); active capture always holds",
    } : name === "launch-on-threat" ? {
      cooldown: "cooldown:1–600 seconds between launches (default 60)", maxCount: "maxCount:integer 1–16 launches (default 1)",
      point: "point:{x,y,vx,vy,layer} protected commander point; layer required",
      allowFlightChange: "allowFlightChange:boolean (default true without capture hardware, false with it); active capture always holds",
    } : name === "range-the-shooter" ? {
      duration: "duration:1–30 seconds per cue (default 10); then restore prior sensor settings",
      duty: "duty:.01–1 cue duty (default .5)", cooldown: "cooldown:1–600 seconds between cues (default 30)",
      maxCount: "maxCount:null (default; re-arm after each cooldown), or integer 1–16 lifetime cues",
      reacquire: "reacquire:boolean (default true); widen a delivered track cue beyond its 3sigma aperture, search when stale/unknown",
      maxWidth: "maxWidth:width–2π radians (default 2π); bounds reacquisition width; widening lowers gain and active reach",
    } : name === "protected-terminal" ? {
      width: "width:.01–π/2 radians (default .2) target-facing concealment arc",
      concealBands: "concealBands:1–7 distinct module bands (default drive,warhead,deceiver); no projection",
      maxAgeSeconds: "maxAgeSeconds:1–60s original target measurement/own damage freshness (default 30)",
      evadeSeconds: "evadeSeconds:1–30s rated lateral jink (default 5); restore saved terminal leg/clocks",
      allowFlightChange: "allowFlightChange:boolean (default true without capture hardware, false with it)",
    } : name === "payload-defense" ? {
      band: "band:warhead(default)|drive|sensor|laser|shield|deceiver|capture|quantum-endpoint|any; delivered band evidence (present or weak); any=kinematic only",
      requireBands: "requireBands:1–3 additional distinct bands; each must meet minConfidence with its original measurement age",
      minConfidence: "minConfidence:0–1 band evidence (default .1, weak counts)",
      rangeKm: "rangeKm:km current range limit (default 1000)", maxAgeSeconds: "maxAgeSeconds:1–60s track and band freshness (default 15)",
      minClosingKmS: "minClosingKmS:km/s closing speed (default .1)", ttcaSeconds: "ttcaSeconds:1–600s to closest approach (default 120)",
      missKm: "missKm:km constant-velocity miss distance (default 200)",
      laser: "laser:boolean retask lasers for qualifying threats (default true); false leaves the laser settings unchanged",
      shield: "shield:boolean face known-width shields toward it (default true); shields stop laser pulses, not blast",
      evade: "evade:boolean bounded rated burn away from the predicted miss vector (default false); capture departs only with explicit return:{…} and allowFlightChange:true",
      power: "power:.01–1 rated evasion drive fraction (default 1)", evadeSeconds: "evadeSeconds:1–30s burn (default 8); then prior flight/clocks resume",
      duration: "duration:5–120s cue hold, re-checked at expiry (default 30)", cooldown: "cooldown:1–600s between engagements (default 5)",
      maxCount: "maxCount:integer 1–16 engagements (default 16)",
      allowFlightChange: "allowFlightChange:boolean (default true without capture hardware, false with it); evade needs true",
      urgentThreatFallback: "urgentThreatFallback:boolean (default false); true appends threats after the existing laser priority list instead of leading with threats",
      return: "return:{quietSeconds?,shieldAtLeast?,shieldBasis?,maxAwaySeconds?} opt-in capture-aware escape/return; quiet includes qualifying delivered payload tracks and fire; away timeout still applies",
    } : name === "heat-guard" ? {
      heatAbove: "heatAbove:0.1–10 own peak live drive heat in minutes of full emergency power (default 1; about 0.8% next-minute burnout risk per drive)",
      fallback: "fallback:none(default)|coast; coast only when the rated re-issue cannot validate (abandons the task until a commander order)",
    } : name === "steady-shield" ? {
      maxAgeSeconds: "maxAgeSeconds:1–60s fire/track freshness (default 30)", rangeKm: "rangeKm:km track range (default 2000)",
      duration: "duration:5–120s cue hold, re-checked at expiry (default 30)", cooldown: "cooldown:1–600s (default 5)",
      maxCount: "maxCount:integer 1–16 engagements (default 16)",
    } : {}) };
    return `${name} params (all inside params:{}): ${presetParams(name).map(k => docs[k]).join("; ")}` +
      `${name === "evade-and-return" ? ". Requires trigger and all eight finite budget limits" :
        presetRequires[name] ? `. Requires ${presetRequires[name]}` : ". All optional"}. ${presetInference[name]}`;
  }
  function preset(name, p, ship) {
    if (!presets.includes(name)) invalid("preset", `Choose ${presets.join(", ")}.`);
    const allowed = presetParams(name), usage = presetUsage(name);
    const paramError = (path, problem) => invalid(path, `${problem} ${usage}`);
    const unknown = object(p) ? Object.keys(p).filter(k => !allowed.includes(k)) : [];
    if (!object(p)) paramError("params", "params must be an object.");
    if (unknown.length) paramError("params", `${name} does not accept ${unknown.join(", ")}.`);
    if (name === "fire-quality" || name === "cold-hunter") {
      const key = name === "fire-quality" ? "fireQuality" : "coldHunter";
      const config = { moduleIds: ship.inventory.filter(m => m.hp > 0 && m.type === "laser").map(m => m.id),
        maxAgeSeconds: 8, cooldown: 30, maxCount: 3,
        ...(key === "fireQuality" ? { maxGapSeconds: 2, width: .2, duration: 10 } : { allowSingleContact: false }), ...copy(p) };
      const response = { id: name, when: reflexEngine().kinds[key], description: presetOrders[name], orders: {}, [key]: config };
      try { reflexEngine().validate(response); }
      catch (error) { paramError(String(error.field).replace(/^response\.\w+/, "params"), error.message); }
      return { options: [], wakeWhen: [], responses: [response] };
    }
    for (const key of ["bodyId", "friendlyId", "contactId"]) if (p[key] !== undefined &&
        (typeof p[key] !== "string" || !p[key].trim() || p[key].length > 100))
      paramError("params." + key, `params.${key} must be a nonblank ID string.`);
    for (const key of ["rangeKm", "horizon", "evadeSeconds", "threatRangeKm"]) if (p[key] !== undefined &&
        (!Number.isFinite(p[key]) || p[key] <= 0 || ["horizon", "evadeSeconds"].includes(key) && p[key] > 600))
      paramError("params." + key, `params.${key} must be a positive number${["horizon", "evadeSeconds"].includes(key) ? " of at most 600 seconds" : ""}.`);
    for (const key of ["hpLossFraction", "shieldFraction"]) if (p[key] !== undefined && (!Number.isFinite(p[key]) || p[key] <= 0 || p[key] > 1))
      paramError("params." + key, `params.${key} must be a fraction in (0,1].`);
    for (const key of ["reserveSeconds", "clearSeconds"]) if (p[key] !== undefined &&
        (!Number.isFinite(p[key]) || p[key] < 1 || p[key] > 600))
      paramError("params." + key, `params.${key} must be 1–600 seconds.`);
    if (p.resume !== undefined && typeof p.resume !== "boolean") paramError("params.resume", "params.resume must be boolean.");
    const simpleReturn = ["withdraw-on-fire", "evade-on-fire"].includes(name);
    if (p.return !== undefined && (simpleReturn ? typeof p.return !== "boolean" : p.return !== false && returnProblem(p.return)))
      paramError("params.return", simpleReturn ? "return must be boolean." : `params.return is false or ${returnProblem(p.return)}`);
    if (p.allowFlightChange !== undefined && typeof p.allowFlightChange !== "boolean")
      paramError("params.allowFlightChange", "allowFlightChange must be boolean.");
    const siteModes = name === "withdraw-on-fire" ? ["only", "never", "any"] : ["hold", "depart"];
    if (p.whileExtracting !== undefined && !siteModes.includes(p.whileExtracting))
      paramError("params.whileExtracting", `Choose ${siteModes.join(", ")}.`);
    if (p.direction !== undefined && !["lateral", "away"].includes(p.direction))
      paramError("params.direction", "Choose lateral or away.");
    if (p.preserveWorkerId !== undefined && (typeof p.preserveWorkerId !== "string" || !p.preserveWorkerId.trim() ||
        p.preserveWorkerId.length > 100 || p.whileExtracting !== undefined))
      paramError("params.preserveWorkerId", "preserveWorkerId names one selected capture keeper; do not combine it with whileExtracting. It compiles to hold on the keeper and depart on the other workers.");
    if (p.escapeBelow !== undefined && (!Number.isFinite(p.escapeBelow) || p.escapeBelow <= 0 || p.escapeBelow > 1 ||
        p.escapeBelow >= (p.shieldFraction ?? .3)))
      paramError("params.escapeBelow", "params.escapeBelow must be an aggregate shield fraction in (0,1] below shieldFraction (default .3), e.g. .15.");
    if (p.withdrawal !== undefined) {
      const d = p.withdrawal, path = "params.withdrawal";
      if (!object(d) || Object.keys(d).some(k => !["shieldBelow", "shieldBasis", "alternatives", "return"].includes(k)))
        paramError(path, "Use only shieldBelow, shieldBasis, alternatives and return.");
      if (!(Number.isFinite(d.shieldBelow) && d.shieldBelow > 0 && d.shieldBelow <= 1))
        paramError(path + ".shieldBelow", "Author a shield fraction in (0,1]; zero reserve also meets this trigger.");
      if (!["aggregate", "weakest", "lowest", "facing"].includes(d.shieldBasis))
        paramError(path + ".shieldBasis", "Author aggregate, weakest, lowest or facing.");
      if (p.escapeBelow !== undefined || p.return !== undefined || p.evadeSeconds !== undefined)
        paramError(path, "Do not combine withdrawal with escapeBelow, return or evadeSeconds.");
      if (!object(d.return) || !Number.isFinite(d.return.quietSeconds) || !Number.isFinite(d.return.maxAwaySeconds) || returnProblem(d.return))
        paramError(path + ".return", "Author a return with quietSeconds and maxAwaySeconds; " + (returnProblem(d.return) || "both limits are required."));
      validateEscape({ alternatives: d.alternatives, return: d.return }, path);
      for (const [i, alternative] of d.alternatives.entries())
        if (!object(alternative) || !alternative.to &&
            !(Number.isFinite(alternative.seconds) && alternative.seconds >= 1 && alternative.seconds <= 30))
          paramError(`${path}.alternatives[${i}]`, "Each burn requires an explicit 1–30 second duration; otherwise author a cover destination in to.");
    }
    if (name === "hold-site" && p.escapeBelow === undefined && p.withdrawal === undefined)
      for (const key of ["evadeSeconds", "return", "allowFlightChange"]) if (p[key] !== undefined)
        paramError("params." + key, `params.${key} applies to hold-site only with params.escapeBelow (the lethal-reserve escape-and-return).`);
    if (name === "evade-and-return") {
      if (!["incoming-beams", "damage", "shield-low", "contact-band"].includes(p.trigger))
        paramError("params.trigger", "Choose incoming-beams, damage, shield-low or contact-band; this is a delivered-evidence trigger, not a model wish.");
      const problem = evasionBudgetProblem(p.budget, true);
      if (problem) paramError("params.budget", problem);
      if (p.trigger === "contact-band") validateCondition({ type: "contact-band", ...p.contactBand }, "params.contactBand");
      else if (p.contactBand !== undefined) paramError("params.contactBand", "contactBand applies only to trigger:contact-band.");
    }
    if (["evade-on-fire", "depletion-under-fire", "evade-and-return"].includes(name)) {
      if (p.power !== undefined && !(Number.isFinite(p.power) && p.power > 0 && p.power <= 1))
        paramError("params.power", "power must be in (0,1] of rated thrust.");
      for (const key of ["duration", "cooldown"]) if (p[key] !== undefined &&
          !(Number.isFinite(p[key]) && p[key] >= 1 && p[key] <= 600))
        paramError("params." + key, `${key} must be 1–600 seconds.`);
      if (p.maxCount !== undefined && !(Number.isInteger(p.maxCount) && p.maxCount >= 1 && p.maxCount <= 16))
        paramError("params.maxCount", "maxCount must be an integer from 1 to 16.");
    }
    if (p.shieldBasis !== undefined && !shieldBases.includes(p.shieldBasis))
      paramError("params.shieldBasis", `params.shieldBasis must be ${shieldBases.join(" or ")}.`);
    if (p.shieldMode !== undefined && !["auto", "steady", "sync-open"].includes(p.shieldMode))
      paramError("params.shieldMode", "params.shieldMode must be auto, steady or sync-open.");
    if (p.facing !== undefined && !["incoming", "keep"].includes(p.facing))
      paramError("params.facing", "facing must be incoming or keep.");
    if (name === "sustained-cover" && p.evadeSeconds !== undefined && (p.point || p.bodyId))
      paramError("params.evadeSeconds", "evadeSeconds controls only the away-bearing burn, not a point/body withdrawal.");
    if (name === "hold-station") {
      if ((p.bodyId !== undefined) === (p.friendlyId !== undefined))
        paramError("params", "Choose exactly one public bodyId or friendlyId.");
      if (!object(p.offset) || Object.keys(p.offset).some(k => !["x", "y"].includes(k)) ||
          ![p.offset.x, p.offset.y].every(Number.isFinite))
        paramError("params.offset", "Choose a finite map-frame offset:{x,y} in km.");
      if (p.priority !== undefined && !["time-to-impact", "nearest", "threat-utility"].includes(p.priority))
        paramError("params.priority", "Choose time-to-impact, nearest or threat-utility.");
      if (p.friendlyId === ship.id) paramError("params.friendlyId", "Choose another friendly hull.");
    }
    if (p.point !== undefined && (!object(p.point) || ["x", "y", "vx", "vy"].some(k => !Number.isFinite(p.point[k])) ||
        p.point.layer !== undefined && ![0, 1, 2].includes(p.point.layer)))
      paramError("params.point", "params.point needs finite x,y,vx,vy and optional layer (0,1,2).");
    const requireParam = key => { if (p[key] === undefined) paramError("params." + key, `${name} requires params.${key}.`); return copy(p[key]); };
    const live = (ship.inventory || []).filter(m => m.hp > 0), has = type => live.some(m => m.type === type);
    const defensive = has("shield") ? { shield: defensiveShield(p, ship) } : {};
    const shieldDescription = defensive.shield?.strategy === "sync-open" ? "laser-synchronized shields (open only for own pulses)" : "steady shields (blocks own pulses)";
    const shieldRevert = has("shield") ?
      { revert: { afterSeconds: p.clearSeconds ?? 30, restore: "pre-response" } } : {};
    const weapons = has("laser") ? { laser: { enabled: true, mode: "auto", firePolicy: "standard", targetId: null, targetIds: null } } : {};
    const hardwareError = type => {
      try { invalid("preset", `${ship.id} needs operational ${type} hardware for ${name}.`, ship.id); }
      catch (error) { error.missingHardware = type; error.issues[0].missingHardware = type; throw error; }
    };
    if (name === "withdraw-on-fire") {
      if (!has("drive")) hardwareError("drive");
      if (p.minHpLoss !== undefined && !(Number.isFinite(p.minHpLoss) && p.minHpLoss > 0))
        paramError("params.minHpLoss", "minHpLoss must be a positive finite HP loss.");
      if (p.shieldBasis !== undefined && !["aggregate", "any-facing"].includes(p.shieldBasis))
        paramError("params.shieldBasis", "Choose aggregate or any-facing.");
      if (p.evadeSeconds !== undefined && !(p.evadeSeconds >= 10 && p.evadeSeconds <= 180))
        paramError("params.evadeSeconds", "evadeSeconds must be 10–180 seconds.");
      if (p.shield !== undefined && typeof p.shield !== "boolean") paramError("params.shield", "shield must be boolean.");
      const responses = [];
      if (p.allowFlightChange ?? !has("capture")) {
        const seconds = p.evadeSeconds ?? 60, whileExtracting = p.whileExtracting ?? (has("capture") ? "never" : "any");
        const escape = { sustainSeconds: 0, alternatives: openingAlternatives(seconds),
          ...(p.return ? { return: { ...RETURN_DEFAULTS } } : {}) };
        const rule = { description: presetOrders[name], orders: {}, whileExtracting, escape };
        responses.push({ ...rule, id: name, when: "damage", minHpLoss: p.minHpLoss ?? .01 });
        if (has("shield") && p.shieldFraction !== undefined) responses.push({ ...rule, id: `${name}-reserve`, when: "shield-low",
          shieldBelow: p.shieldFraction, shieldBasis: p.shieldBasis ?? "aggregate" });
      }
      if (has("shield") && p.shield !== false) responses.push({
        id: `${name}-shield`, when: "threat-bearing", description: "Face known shield arcs toward fresh received fire or a delivered threat.",
        orders: {}, steadyShield: { maxAgeSeconds: 30, rangeKm: 2000, duration: 30, cooldown: 5, maxCount: 16,
          ...(p.shield === true ? { posture: "laser-sync" } : { facingOnly: true }) }
      });
      return { options: [], wakeWhen: [], responses };
    }
    if (name === "escape-on-pickup") {
      for (const type of ["capture", "drive"]) if (!has(type)) hardwareError(type);
      if (p.heading !== undefined && !Number.isFinite(p.heading)) paramError("params.heading", "heading must be finite radians.");
      return { options: [], wakeWhen: [], responses: [{ id: name, when: "cargo-acquired", description: presetOrders[name], orders: {},
        pickupEscape: { allowFlightChange: p.allowFlightChange ?? true, maxCount: 1,
          ...(p.heading !== undefined ? { heading: p.heading } : {}) } }] };
    }
    if (name === "mutual-aid") {
      if (!has("drive")) hardwareError("drive");
      const config = { maxDetourKm: 2000, maxAwaySeconds: 180, minClearanceKm: 2,
        maxPower: 1, emergencyPower: false, abandonCapture: false, ...copy(p) };
      const problem = mutualAidProblem(config);
      if (problem) paramError("params", problem);
      return { options: [], wakeWhen: [], responses: [{ id: name, when: "friendly-distress",
        description: presetOrders[name], orders: {}, mutualAid: config }] };
    }
    if (name === "heat-guard") {
      if (!has("drive")) hardwareError("drive");
      if (p.heatAbove !== undefined && !(Number.isFinite(p.heatAbove) && p.heatAbove >= .1 && p.heatAbove <= 10))
        paramError("params.heatAbove", "heatAbove must be 0.1–10 minutes of full emergency heat.");
      if (p.fallback !== undefined && !["none", "coast"].includes(p.fallback)) paramError("params.fallback", "fallback must be none or coast.");
      return { options: [], wakeWhen: [], responses: [{ id: "heat-guard", when: "drive-heat", heatAbove: p.heatAbove ?? 1,
        description: presetOrders[name], orders: {}, heatGuard: { fallback: p.fallback ?? "none" } }] };
    }
    if (name === "extractor-evac" || name === "armed-escort") {
      const evac = name === "extractor-evac";
      for (const type of evac ? ["shield", "capture"] : ["shield", "laser", "sensor"]) if (!has(type)) hardwareError(type);
      if (evac && p.allowFlightChange !== undefined && typeof p.allowFlightChange !== "boolean")
        paramError("params.allowFlightChange", "Use a boolean.");
      const shield = { id: `${name}-shield`, when: "threat-bearing", description: "Face known shield arcs toward fresh fire or a fresh delivered threat.",
        orders: {}, steadyShield: { posture: evac ? "steady" : "laser-sync", maxAgeSeconds: 30, rangeKm: 2000, duration: 30, cooldown: 5, maxCount: 16 } };
      if (!evac) return { responses: [shield, {
        id: "armed-escort-cue", when: "bearing-threat", description: "Widen or re-cue a stale narrow sensor track; retain timing and active posture.",
        orders: {}, ranging: { duration: 10, duty: .5, width: .2, active: true,
          reacquireOnly: true, cooldown: 5, maxCount: null },
      }] };
      if (p.allowFlightChange !== true) return { responses: [shield] };
      if (!has("drive")) hardwareError("drive");
      const retreat = { whileExtracting: "only", orders: {}, escape: { sustainSeconds: 0, alternatives: [
        { from: "bearing:incoming", seconds: 30 }, { from: "bearing:incoming", offset: Math.PI / 2, seconds: 30 },
        { from: "bearing:incoming", offset: -Math.PI / 2, seconds: 30 }, { from: "nearestContact", seconds: 30 },
      ] } };
      return { responses: [
        { ...copy(retreat), id: "extractor-evac-reserve", when: "shield-low", shieldBelow: .1, shieldBasis: "aggregate",
          description: "Aggregate shield reserve below 10% during active capture: attempt one forecast-clear emergency departure." },
        { ...retreat, id: "extractor-evac-damage", when: "damage", minHpLoss: .01,
          description: "New internal damage during active capture: attempt one forecast-clear emergency departure." },
        shield,
      ] };
    }
    if (["clear-fire-lane", "launch-on-threat", "range-the-shooter", "payload-defense", "protected-terminal", "steady-shield"].includes(name)) {
      const key = { "clear-fire-lane": "laneClearance", "launch-on-threat": "launch", "range-the-shooter": "ranging",
        "payload-defense": "payloadDefense", "protected-terminal": "protectedTerminal", "steady-shield": "steadyShield" }[name];
      if (key === "protectedTerminal") {
        for (const type of ["drive", "warhead", "deceiver"]) if (!has(type)) hardwareError(type);
        const config = { width: .2, concealBands: ["drive", "warhead", "deceiver"], maxAgeSeconds: 30,
          power: 1, evadeSeconds: 5, cooldown: 30, maxCount: 3, allowFlightChange: !has("capture"), ...copy(p) };
        const response = { id: name, when: reflexEngine().kinds[key], description: presetOrders[name], orders: {}, [key]: config };
        try { reflexEngine().validate(response); }
        catch (error) { paramError(error.field, error.message); }
        return { responses: [response] };
      }
      if (key === "payloadDefense" || key === "steadyShield") {
        const config = key === "steadyShield" ? { maxAgeSeconds: 30, rangeKm: 2000, duration: 30, cooldown: 5, maxCount: 16, ...copy(p) } :
          { ...reflexEngine().payloadDefaults, laser: true, shield: true, evade: false, power: 1, evadeSeconds: 8, duration: 30,
            cooldown: 5, maxCount: 16, allowFlightChange: !has("capture"), urgentThreatFallback: false, ...copy(p) };
        const response = { id: name, when: reflexEngine().kinds[key], description: presetOrders[name], orders: {}, [key]: config };
        try { reflexEngine().validate(response); }
        catch (error) { paramError(String(error.field || "").replace(/^response\.\w+\.?/, "params.").replace(/\.$/, "") || "params", error.message); }
        if (key === "steadyShield") {
          if (!has("shield")) hardwareError("shield");
          if (has("laser")) paramError("preset", `${ship.id} has a live laser; steady-shield is for laserless hulls. Use hold-site or payload-defense.`);
        } else {
          if (config.evade && !has("drive")) hardwareError("drive");
          if (!(config.laser && has("laser") || config.shield && has("shield") || config.evade)) hardwareError(config.laser ? "laser" : "shield");
        }
        return { options: [], wakeWhen: [], responses: [response] };
      }
      const config = key === "laneClearance" ? { power: .5, maxSeconds: 10, cooldown: 30, maxCount: 3, allowFlightChange: !has("capture"), ...copy(p) } :
        key === "launch" ? { protectedIds: [ship.id], rangeKm: 2000, maxAgeSeconds: 30, horizon: 120, cooldown: 60, maxCount: 1,
          allowFlightChange: !has("capture"), ...copy(p) } :
          { duration: 10, duty: .5, width: .2, active: true, cooldown: 30, maxCount: null,
            reacquire: true, maxWidth: 2 * Math.PI, ...copy(p) };
      const response = { id: name, when: reflexEngine().kinds[key], description: presetOrders[name], orders: {}, [key]: config };
      reflexEngine().validate(response);
      for (const type of key === "laneClearance" ? ["drive", "laser"] : key === "launch" ? ["drive", "warhead"] : ["sensor"])
        if (!has(type)) hardwareError(type);
      return { options: [], wakeWhen: [], responses: [response] };
    }
    const hold = p.preserveWorkerId ? { whileExtracting: ship.id === p.preserveWorkerId ? "hold" : "depart" } :
      p.whileExtracting ? { whileExtracting: p.whileExtracting } : {};
    const permitFlight = () => {
      if (!has("capture") || p.allowFlightChange === true) return;
      try { invalid("params.allowFlightChange", `${ship.id} carries objective hardware; ${name} can leave a site and reset coupling. Explicitly permit flight changes with params:{allowFlightChange:true}, or use hold-site with shields.`, ship.id); }
      catch (error) {
        error.recovery = error.issues[0].recovery = `set_captain_orders({ships:["${ship.id}"],preset:"${name}",params:{allowFlightChange:true},snapshotId}) only if site departure is intended; otherwise choose hold-site if shielded or retain flight.`;
        throw error;
      }
    };
    // Departing cover/escape presets: explicit return spec, resume:true, or by default on capture hulls.
    const departureReturn = () => {
      if (p.return === false || p.resume === false && p.return === undefined) return undefined;
      const quietSeconds = Math.max(5, p.clearSeconds ?? 30);
      if (object(p.return)) {
        const spec = returnSpec({ quietSeconds, ...p.return,
          maxAwaySeconds: p.return.maxAwaySeconds ?? Math.max(300, p.return.quietSeconds ?? quietSeconds) });
        const problem = returnProblem(spec);
        if (problem) paramError("params.return", problem);
        return spec;
      }
      return p.resume === true || has("capture") ? returnSpec({ quietSeconds, maxAwaySeconds: Math.max(300, quietSeconds) }) : undefined;
    };
    const opts = [], wakes = [];
    const option = (id, label, chooseWhen, change) => opts.push({ id, label, chooseWhen, change });
    const wake = (id, condition) => wakes.push({ id, condition });
    // A station is a commander point or an 80 km orbit of a public body; hold presets without one keep the current flight.
    const station = () => p.point !== undefined ? { mode: "waypoint", point: copy(p.point) } :
      p.bodyId !== undefined ? { mode: "orbit", bodyId: p.bodyId, altitude: 80 } : null;
    const safePoint = () => station() || paramError("params.point", `${name} requires params.point or params.bodyId.`);
    const evade = () => {
      opts.push({ id: "evade", label: "Evade enemy track", chooseWhen: `A delivered enemy is within ${p.threatRangeKm ?? 2000} km and separation is necessary.`,
        precondition: { type: "contact-within", rangeKm: p.threatRangeKm ?? 2000 },
        action: { verb: "evade", from: "nearestContact", seconds: p.evadeSeconds ?? 60 } });
      opts.push({ id: "evade-beams", label: "Evade incoming light", chooseWhen: "Received light requires separation without a useful ranged track.",
        action: { verb: "evade", from: "bearing:incoming", seconds: p.evadeSeconds ?? 60 } });
      if (has("shield")) opts.push({ id: "shields", label: "Raise shields", chooseWhen: "Received threats warrant protecting the hull.",
        action: { verb: "shield-schedule", preset: "all-on" } });
    };
    if (["evade-on-fire", "depletion-under-fire", "evade-and-return"].includes(name)) {
      if (!has("drive")) hardwareError("drive");
      permitFlight();
      const evasion = { power: p.power ?? p.budget?.maxPower ?? 1,
        duration: p.duration ?? (p.budget ? Math.min(8, p.budget.maxBurnSeconds) : 10), cooldown: p.cooldown ?? 30,
        maxCount: p.maxCount ?? 3, allowFlightChange: p.allowFlightChange === true,
        ...(p.direction !== undefined ? { direction: p.direction } : {}),
        ...(p.return !== undefined ? { return: p.return } : {}),
        ...(name === "evade-and-return" ? { budget: copy(p.budget) } : {}) };
      const depletion = { ...depletionDefaults, ...p.depletion };
      if (name === "depletion-under-fire") validateDepletion(depletion, "params.depletion");
      return { options: [], wakeWhen: [], responses: (name === "evade-and-return" ? [p.trigger] : name === "depletion-under-fire" ?
        ["depletion-under-fire"] : ["incoming-beams", "damage"]).map((when, i) => ({
        id: ["depletion-under-fire", "evade-and-return"].includes(name) ? name : i ? "evade-damage" : "evade-fire", when,
        description: `${p.direction === "away" ? "Open range" : "Lateral evasion"} from fresh own received bearing or delivered enemy track; ${
          p.return === false ? "no automatic return" : "resume prior flight and clocks"}.`,
        orders: {}, evasion: copy(evasion), rearm: { cooldownSeconds: evasion.cooldown }, ...hold,
        ...(name === "depletion-under-fire" ? { depletion } : {}),
        ...(when === "shield-low" ? { shieldBelow: p.shieldFraction ?? .2, shieldBasis: p.shieldBasis ?? "lowest" } : {}),
        ...(when === "contact-band" ? { contactBand: copy(p.contactBand) } : {}),
      })) };
    } else if (name === "excavate-under-fire") {
      if (p.bodyId === undefined) opts.push({ id: "return-to-site", label: "Excavate", chooseWhen: "The site is clear enough to resume the assigned excavation.",
        action: { verb: "resume-capture", site: "current" } });
      else option("return-to-site", "Excavate", "The site is clear enough to resume the assigned excavation.",
        { flight: { mode: "capture", bodyId: p.bodyId } });
      if (has("shield")) opts.push({ id: "shields", label: "Defend in place", chooseWhen: "Defend without leaving capture geometry.",
        action: { verb: "shield-schedule", preset: "facing:incoming" } });
    } else if (name === "escort") {
      opts.push({ id: "escort", label: "Follow friendly", chooseWhen: "Rejoin the assigned friendly using received CV navigation.",
        action: { verb: "rejoin", ship: requireParam("friendlyId") } });
      if (has("laser")) opts.push({ id: "defend", label: "Defend escort", chooseWhen: "Delivered threats warrant defensive fire.",
        action: { verb: "weapons-free", targets: "auto" } });
      evade();
    } else if (name === "strike") {
      const contactId = requireParam("contactId");
      option("engage", "Intercept and engage", "The delivered target remains worth approaching and own condition permits engagement.",
        { flight: { mode: "intercept", profile: "least-time", contactId, range: p.rangeKm ?? 1000, horizon: p.horizon ?? 600 },
          systems: { laser: { enabled: true, mode: "track", firePolicy: "standard", targetId: contactId, targetIds: null } } });
      evade();
    } else if (name === "sustained-cover") {
      for (const type of ["shield", "drive"]) if (!has(type)) hardwareError(type);
      const back = departureReturn();
      permitFlight();
      return { options: [], wakeWhen: [], responses: [{
        id: "sustained-cover", when: "sustained-cover", description: `Face received fire with ${shieldDescription}; withdraw before shield reserve exhaustion.`,
        cover: { reserveFraction: p.shieldFraction ?? .3, reserveSeconds: p.reserveSeconds ?? 30,
          clearSeconds: p.clearSeconds ?? 30, resume: false, shieldBasis: p.shieldBasis ?? "weakest", ...(back ? { return: back } : {}),
          withdrawal: p.point || p.bodyId ? safePoint() : { mode: "burn", heading: 0, power: 1, duration: p.evadeSeconds ?? 60 } },
        orders: { systems: defensive }, ...hold,
      }] };
    } else if (name === "evade-and-shield") {
      if (!has("drive") && !has("shield")) hardwareError("drive or shield");
      if (has("drive")) permitFlight();
      const seconds = p.evadeSeconds ?? 60, back = departureReturn();
      const alternatives = [{ from: "bearing:incoming", seconds }, { from: "bearing:incoming", offset: Math.PI / 2, seconds },
        { from: "bearing:incoming", offset: -Math.PI / 2, seconds }, ...(p.bodyId ? [{ to: `body:${p.bodyId}` }] : [])];
      const responses = has("shield") && has("drive") ? [{
        id: "evade-and-shield", when: "sustained-cover",
        description: "Face received fire; before projected shield reserve exhaustion choose the body-clear escape with best delivered-threat separation.",
        cover: { reserveFraction: p.shieldFraction ?? .3, reserveSeconds: p.reserveSeconds ?? 30,
          clearSeconds: p.clearSeconds ?? 30, resume: false, shieldBasis: p.shieldBasis ?? "weakest", ...(back ? { return: back } : {}),
          withdrawal: { mode: "burn", heading: 0, power: 1, duration: seconds } },
        escape: { alternatives }, orders: { systems: defensive }, ...hold }] : has("shield") ? [{
        id: "shield-protect", when: "shield-low", shieldBelow: p.shieldFraction ?? .3, shieldBasis: p.shieldBasis ?? "weakest",
        description: `Shield reserve low: ${shieldDescription} (no operational drive to escape).`, orders: { systems: defensive }, ...shieldRevert }] : [{
        id: "evade-fire", when: "incoming-beams", description: "Received fire (unshielded): choose the body-clear escape with best delivered-threat separation.",
        orders: {}, escape: { alternatives: alternatives.filter(a => !a.to), ...(back ? { return: back } : {}) }, ...hold }];
      return { options: [], wakeWhen: [], responses };
    } else if (name === "hold-station") {
      if (!has("drive")) hardwareError("drive");
      return { options: [], wakeWhen: [], responses: [] };
    } else if (name === "shield-on-fire") {
      for (const type of ["shield", "laser"]) if (!has(type)) hardwareError(type);
      const revert = { afterSeconds: p.clearSeconds ?? 30, restore: "pre-response" };
      const raise = { systems: defensive };
      return { options: [], wakeWhen: [], responses: [
        { id: "shield-on-fire", when: "incoming-beams", description: `Received beams: ${shieldDescription}.`,
          orders: copy(raise), shieldFacing: p.facing ?? "incoming", revert: copy(revert) },
        { id: "shield-on-damage", when: "damage", description: `Own hardware damaged: ${shieldDescription}.`,
          orders: copy(raise), shieldFacing: p.facing ?? "incoming", revert: { ...copy(revert), quiet: "damage" } }] };
    } else if (name === "hold-site") {
      if (!has("shield")) hardwareError("shield");
      // Baseline shield responses preserve flight; an authored withdrawal precedes them.
      const raise = { systems: defensive }, quiet = p.clearSeconds ?? 30;
      const below = p.shieldFraction ?? .3, restore = { afterSeconds: quiet, restore: "pre-response" };
      // Optional lethal-reserve branch: below escapeBelow (aggregate) the hull leaves on a forecast-checked escape and,
      // on capture hulls, returns to the saved task through the validated return. Listed first so it outranks the bank hold.
      let escape = [];
      if (p.withdrawal) {
        if (!has("drive")) hardwareError("drive");
        permitFlight();
        const d = p.withdrawal;
        escape = [{ id: "hold-site-withdrawal", when: "shield-low", shieldBelow: d.shieldBelow, shieldBasis: d.shieldBasis,
          description: `Own ${d.shieldBasis} shield below ${d.shieldBelow}: authorized withdrawal, then revalidate the saved task; no survival guarantee.`,
          orders: {}, escape: { alternatives: copy(d.alternatives), return: copy(d.return), sustainSeconds: 0, authoredOnly: true } }];
      }
      if (p.escapeBelow !== undefined) {
        if (!has("drive")) hardwareError("drive");
        permitFlight();
        const seconds = p.evadeSeconds ?? 30, back = departureReturn();
        escape = [{ id: "hold-site-escape", when: "shield-low", shieldBelow: p.escapeBelow, shieldBasis: "aggregate",
          description: `Aggregate shield below ${p.escapeBelow}: forecast-checked escape from received fire${back ? ", then validated return to the saved task" : ""}.`,
          orders: copy(raise), escape: { alternatives: [{ from: "bearing:incoming", seconds }, { from: "bearing:incoming", offset: Math.PI / 2, seconds },
            { from: "bearing:incoming", offset: -Math.PI / 2, seconds }], ...(back ? { return: back } : {}) } }];
      }
      return { options: [], wakeWhen: [], responses: [...escape,
        { id: "hold-site-fire", when: "incoming-beams", description: `Received beams at the site: ${shieldDescription}; capture and orbit unchanged.`,
          orders: copy(raise), shieldFacing: p.facing ?? "incoming", revert: copy(restore) },
        { id: "hold-site-damage", when: "damage", description: `Own hardware damaged at the site: ${shieldDescription}; capture and orbit unchanged.`,
          orders: copy(raise), shieldFacing: p.facing ?? "incoming", revert: { ...copy(restore), quiet: "damage" } },
        { id: "hold-site-bank", when: "shield-low", shieldBelow: below, shieldBasis: p.shieldBasis ?? "lowest",
          description: `A shield bank is low: ${shieldDescription}; capture and orbit unchanged.`,
          orders: copy(raise), shieldFacing: p.facing ?? "incoming", revert: { ...copy(restore), shieldAtLeast: below, shieldBasis: p.shieldBasis ?? "lowest" } }] };
    } else if (name === "withdraw") {
      option("withdraw", "Withdraw to point", "Continue or restore withdrawal toward the commander-specified safe point.",
        { flight: safePoint(), ...(has("shield") ? { systems: defensive } : {}) });
    } else {
      const systemsChange = { ...defensive, ...weapons, ...(name === "picket" ? { sensor: { active: true, mode: "auto" } } : {}) };
      const flight = station();
      if (flight || Object.keys(systemsChange).length)
        option("hold", flight ? "Hold station" : "Hold and defend", flight ? "Maintain or restore station at the assigned point or body." :
          "Keep the current flight with defensive systems ready.", { ...(flight ? { flight } : {}), systems: systemsChange });
      if (name !== "hold-and-defend") evade();
      else if (has("shield")) opts.push({ id: "shields", label: "Defend in place", chooseWhen: "Defend without changing the current flight or capture task.",
        action: { verb: "shield-schedule", preset: "facing:incoming" } });
    }
    wake("hull-damage", { type: "hp-loss", fraction: p.hpLossFraction ?? .2 });
    if (has("shield")) wake("shield-reserve", { type: "shield-below", fraction: p.shieldFraction ?? .3, basis: p.shieldBasis ?? "weakest" });
    wake("guidance-failed", { type: "flight-failed" });
    if (p.threatRangeKm !== undefined) wake("near-contact", { type: "contact-within", rangeKm: p.threatRangeKm });
    // Deterministic protection before hull loss: no model call, once per crossing below the reserve.
    const responses = ["excavate-under-fire", "hold-and-defend"].includes(name) && has("shield") ? [{
      id: "shield-protect", when: "shield-low", shieldBelow: p.shieldFraction ?? .3, shieldBasis: p.shieldBasis ?? "weakest",
      description: `Shield reserve low: ${shieldDescription}; preserve navigation and capture.`,
      orders: { systems: defensive }, ...shieldRevert }] : [];
    return { options: opts, wakeWhen: wakes, responses };
  }
  const presetRequires = { "excavate-under-fire": null, escort: "friendlyId", strike: "contactId", picket: null,
    "hold-and-defend": null, withdraw: "point or bodyId", "evade-and-shield": null, "shield-on-fire": null, "hold-site": null,
    "hold-station": "(bodyId or friendlyId), offset:{x,y}", "heat-guard": null };
  // Shield base for shield-on-fire: raised continuously except while an own laser pulse is in flight.
  const shieldOnFireBase = { enabled: true, strategy: "sync-open", syncSystem: "laser" };
  function defensiveShield(params, ship) {
    const strategy = params.shieldMode && params.shieldMode !== "auto" ? params.shieldMode :
      (ship.inventory || []).some(m => m.hp > 0 && m.type === "laser") ? "sync-open" : "steady";
    return { enabled: true, strategy, ...(strategy === "sync-open" ? { syncSystem: "laser" } : {}) };
  }
  // Every live bank with a known width covers the same delivered direction. Preserve its width and
  // its own laser linkage; a hull-level patch alone cannot override an existing module facing.
  function responseOrders(response, packet) {
    const orders = copy(response.orders);
    const target = strikeTarget(response, packet);
    if (target && orders.flight?.mode === "strike") orders.flight.contactId = target.id;
    if (response.shieldFacing !== "incoming") return orders;
    const bearing = reflexEngine().beam(packet);
    if (!bearing) return orders;
    const modules = (packet.own.inventory || []).filter(m => m.hp > 0 && m.type === "shield")
      .filter(m => Number.isFinite(({ ...packet.own.systems?.shield, ...m.mission }).width))
      .map(m => [m.id, { ...copy(orders.systems?.shield || {}), ...copy(orders.moduleMissions?.[m.id] || {}),
        mode: "fixed", heading: bearing.bearing }]);
    if (modules.length) orders.moduleMissions = { ...orders.moduleMissions, ...Object.fromEntries(modules) };
    return orders;
  }
  function strikePolicy(response) {
    return { binding: response.when === "contact-band" ? "trigger" : "designated",
      rebind: "episode", maxFailures: 2, ...response.strikePolicy };
  }
  function validateStrikePolicy(response, path = "strikePolicy") {
    const p = response.strikePolicy;
    if (p === undefined) return;
    if (!object(p) || Object.keys(p).some(k => !["binding", "rebind", "maxFailures"].includes(k)) ||
        !(response.orders?.flight?.mode === "strike" || response.launch) ||
        p.binding !== undefined && !["trigger", "designated"].includes(p.binding) ||
        p.rebind !== undefined && !["episode", "new-contact"].includes(p.rebind) ||
        p.maxFailures !== undefined && !(Number.isInteger(p.maxFailures) && p.maxFailures >= 1 && p.maxFailures <= 8) ||
        (p.binding === "trigger" || p.rebind === "new-contact") && response.when !== "contact-band")
      invalid(path, "Strike responses accept binding:trigger|designated, rebind:episode|new-contact and maxFailures:1–8. Trigger binding/new-contact rebinding require contact-band.");
  }
  function strikeTarget(response, packet) {
    if (response.when !== "contact-band" || response.orders?.flight?.mode !== "strike") return null;
    const ids = new Set(contactBandMatches(response.contactBand, packet.contacts, packet.own, packet.time));
    const epoch = c => c.measurementEpoch ?? c.measurement?.epoch ?? c.provenance?.observedAt ?? c.epoch;
    const candidates = (packet.contacts || []).filter(c => ids.has(c.id) && c.kind !== "bearing" &&
      [c.x, c.y, c.vx, c.vy, epoch(c)].every(Number.isFinite) &&
      packet.time >= epoch(c) && packet.time - epoch(c) <= response.contactBand.maxAgeSeconds &&
      (c.deliveredAt === undefined || c.deliveredAt <= packet.time));
    if (strikePolicy(response).binding === "designated") {
      const id = response.orders.flight.contactId;
      return candidates.find(c => c.id === id || (c.aliases || []).includes(id)) || null;
    }
    return candidates.sort((a, b) => epoch(b) - epoch(a) || a.id.localeCompare(b.id))[0] || null;
  }
  function coordinatePreserveWorker(request, ships) {
    const params = Array.isArray(request.preset) ? Object.values(request.params || {}) : [request.params || {}];
    for (const p of params.filter(p => p.preserveWorkerId !== undefined)) {
      const keeper = ships.find(s => s.id === p.preserveWorkerId);
      const site = s => {
        const task = s.flight?.mode === "sequence" ? s.flight.legs?.[s.flightProgress?.index ?? 0] : s.flight;
        return task?.mode === "capture" ? task.bodyId :
          s.inventory?.find(m => m.hp > 0 && m.type === "capture" && m.mission?.mode === "capture")?.mission.bodyId;
      };
      const bodyId = keeper && site(keeper);
      if (!bodyId || ships.length < 2 || ships.some(s => s.alive === false || site(s) !== bodyId ||
          !s.inventory?.some(m => m.type === "capture" && m.hp > 0 && !m.payloadId)))
        invalid("params.preserveWorkerId", "Select the live keeper and at least one other operational capture worker assigned to the same body. The keeper holds unfinished work; other workers may depart only within their own authority.");
      compile(projectModuleMissions(request, new Set(keeper.inventory.map(m => m.id))).request, keeper);
    }
    return request;
  }
  const presetParamDocs = {
    maxSeconds: "maxSeconds:1–30s lane-burn bound (default 10)",
    protectedIds: "protectedIds:1–16 own hull IDs (default this hull); delivered reports only",
    maxAgeSeconds: "maxAgeSeconds:1–180s threat/track freshness (default 30)",
    fuseRadius: "fuseRadius:1–12km fixed proximity setting; omitted retains ordinary closest-approach fuse",
    fuseMaxSigma: "fuseMaxSigma:1–2000km; withhold the predictive detonation while own target sigma exceeds it (not with fuseRadius)",
    fuseMaxAge: "fuseMaxAge:1–180s; cap original measurement age for predictive detonation (default off, not with fuseRadius)",
    arm: "arm:terminal|immediate (launch-on-threat default immediate; strike-armed-v1)",
    armRange: "armRange:12–2000km (terminal default 100)",
    duty: "duty:(0,1] cue duty (default .5)", width: "width:.01–π cue radians (default .2)",
    active: "active:boolean (default true); false uses passive aperture",
    uncertaintySigma: "uncertaintySigma:0–6 (default 0); add this many delivered position/velocity sigma to the authored CPA miss gate; unknown uncertainty cannot qualify",
    weakPayloadFallback: "weakPayloadFallback:boolean (default false); explicitly allow fresh warhead evidence≥.1 below minConfidence only when CPA≤90s, sigma(CPA)≤100km and miss≤min(authored missKm,13km+3sigma). Unknown uncertainty, stale bands and additional requireBands still refuse. Cooldown/count, physical admission and departure authority remain unchanged",
    power: "power:(0,1] rated drive fraction (default 1)",
    duration: "duration:1–600 seconds per lateral burn (default 10); then restore prior flight/clocks",
    cooldown: "cooldown:1–600 seconds between burns (default 30), shared by beam/damage triggers",
    maxCount: "maxCount:integer 1–16 burns per installed program (default 3)",
    allowFlightChange: "allowFlightChange:boolean (default false); required on objective/capture hulls, permits leaving the site",
    bodyId: 'bodyId:string public body ID (e.g. "planet-4-moon-1")',
    point: "point:{x,y,vx,vy,layer?} commander point",
    friendlyId: 'friendlyId:string own ship ID (e.g. "a-2")',
    offset: "offset:{x,y} map-frame km from the chosen reference (required)",
    priority: "priority:time-to-impact(default)|nearest|threat-utility laser selection",
    contactId: "contactId:string delivered contact ID",
    rangeKm: "rangeKm:number km (default 1000)", horizon: "horizon:seconds<=600 (default 600)",
    evadeSeconds: "evadeSeconds:seconds<=600 (default 60)",
    whileExtracting: "whileExtracting:hold|depart (default depart); hold keeps a hull with unfinished own site work on site (shields raised toward received fire) instead of departing and resetting coupling",
    preserveWorkerId: "preserveWorkerId:one selected live capture hull at the shared site; keeper holds unfinished work, other selected workers may depart. Explicit commander coordination, not an in-turn peer lookup; mandatory terrain safety can override it",
    depletion: "depletion:{windowSeconds:5–60(default15),minReceipts:1–64(default2),minFireSeconds:0–windowSeconds(default2),moduleLosses:1–64(default2)|null,shieldBelow:0–1(default.2)|null,shieldBasis:aggregate|weakest|lowest(defaultweakest)}; losses OR shield threshold, with sustained own received fire. Null disables one threshold; at least one required",
    escapeBelow: "escapeBelow:(0,shieldFraction) aggregate shield fraction; adds hold-site-escape: forecast-checked escape, then validated return (capture hulls need allowFlightChange:true)",
    hpLossFraction: "hpLossFraction:(0,1] hull-loss wake (default .2)",
    shieldFraction: "shieldFraction:(0,1] shield wake/shield-protect threshold (default .3)",
    shieldMode: 'shieldMode:"auto"(default)|"steady"|"sync-open"; auto synchronizes to all own lasers when installed, otherwise steady; steady blocks own pulses',
    facing: 'facing:"incoming"(default)|"keep"; all shields with known widths face fresh own received beams (≤30s), preserving width and laser synchronization',
    shieldBasis: 'shieldBasis:"weakest" (default: facing latest received bearing, else minimum module), "lowest" (most depleted live bank), "facing" (combined charge of banks covering the latest received bearing; 0 if none covers it, aggregate without a bearing) or "aggregate"',
    threatRangeKm: "threatRangeKm:number km adds a contact-within wake",
    reserveSeconds: "reserveSeconds:1–600s projected time to reserve (default 30)",
    clearSeconds: "clearSeconds:1–600s without received fire (default 30)",
    resume: "resume:boolean return to the saved flight/task after fire clears (default true on capture hulls, else false; same as return:{quietSeconds:clearSeconds,maxAwaySeconds:300})",
    return: "return:false|{quietSeconds?,shieldAtLeast?,shieldBasis?,maxAwaySeconds?,maxPauseSeconds?,maxCouplingLossSeconds?,maxContestExposureSeconds?,maxObjectiveDelaySeconds?,returnBy?}; optional objective limits admit a forecast-budgeted departure and can force return before quiet/shield gates; returnBy is an absolute simulated body-objective regain deadline (otherwise saved-flight restoration), not burn end",
  };
  const presetInference = {
    "withdraw-on-fire": "Live drive. Open range from receiver-local threats on damage or optional low reserve. Capture hulls default to no flight change; no automatic return by default.",
    "escape-on-pickup": "Live capture and drive. Own physical pickup in layer zero authorizes one outward escape, never a return.",
    "extractor-evac": "Live shield and capture. Face steady shields on fresh received fire or delivered threats. Capture and dwell stay intact unless explicit allowFlightChange:true, burn authority and live drives permit a forecast-clear departure on active capture below 10% aggregate shield reserve or with internal damage. No automatic return; commander retasks.",
    "armed-escort": "Live shield, laser and sensor. Face laser-synchronized shields toward fresh received fire or a delivered threat. Temporarily widen or re-cue a stale or uncertain narrow tracked beam, preserving its active and schedule settings. Quiet/expiry restores previous values; no flight, capture or laser changes.",
    "mutual-aid": "Live drives. Core captains request rescue from their own zero-drive telemetry through ordinary friendly messages. Only delivered reports/assignments and authenticated navigation qualify. The target elects the earliest forecast completion then ID among offers received in its two-second collection window. No shared allied module health; excavation kept, unfinished coupling can restart on departure. Forecasts assume no new damage or burnout.",
    "clear-fire-lane": "Live drive+laser. Only an otherwise eligible delivered target blocked by authenticated friendly navigation qualifies. Opposite ID ranks use opposite lateral sides. Capture is never interrupted; insufficient burn budget is reported. Restore prior flight/clocks unless superseded.",
    "launch-on-threat": "Live drive+warhead. Own or delivered protected-hull fire/damage, or a fresh enemy ranged track near the protected hull/point, triggers a receiver-local strike. Bearing-only evidence waits for range; no hidden targeting or automatic arming.",
    "payload-defense": "Live laser and/or shield (drive for evade). Fresh delivered enemy ranged tracks with chosen band evidence and closing/range/closest-approach gates trigger. Lasers prioritize qualifying threats unless urgentThreatFallback:true appends them after existing targets; laser:false leaves lasers alone. Shields stop pulses, not blast. Capture holds unless evade:true, allowFlightChange:true and return:{…} explicitly permit departure: save prior flight/clocks, pause excavation only outside operating geometry, restart unfinished coupling on return. Quiet includes qualifying delivered payload threats/fire; maxAwaySeconds forces a validated return attempt. No threat means no departure.",
    "protected-terminal": "Live drive+warhead+deceiver. Protects only the assigned active strike leg, not an invented target. Narrow concealment follows a fresh receiver-local target estimate; stale target keeps the last heading with a diagnostic. Sensors stay passive, lasers/shields disabled, deceivers conceal without jam/projection. Thrust and remaining bands still emit; cold is not invisible. Own received fire (≤30s) or fresh own damage permits a bounded rated lateral jink, then validated saved strike/clocks resume unless superseded. Nearby tracks/active emitters are not tracking evidence. Fuse and arming are unchanged; replacing a strike with a burn disarms normally and resuming must arm again. No survival/ranging guarantee.",
    "steady-shield": "Live shield, no live laser. Face all known-width banks (steady) toward fresh own received fire (≤30s), else the earliest-closest-approach fresh delivered track within rangeKm. Holds duration, re-checks, then restores exact prior shields. Flight, sensors and capture unchanged; no attack actions. Conflicts with hold-site/shield-on-fire (both write shields).",
    "range-the-shooter": "Live sensor. Cues a fresh own incident-beam bearing without enemy range, or widens a delivered track cue whose 3sigma envelope exceeds its aperture. Stale/unknown cues search up to maxWidth (default 2π); reacquire:false disables this fallback. Temporarily replaces the selected group's cue and schedule, including manually set ones. Use groupIds to bound which groups it can select. Independent search stays unchanged. After duration (1–30s), prior settings return unless superseded. Re-arms after cooldown (default 30s); maxCount:null is unlimited, an explicit integer caps lifetime cues. Wider beams lose gain/reach. Coverage is not detection.",
    "depletion-under-fire": "Opt-in sustained own-fire escalation: own newly observed hardware losses OR a low relevant shield bank within a finite window trigger a bounded body-clear lateral burn, then saved flight/clocks return. Capture requires allowFlightChange:true; hold preserves coupling. Does not create propulsion, relax authority or guarantee survival; before complete drive loss is essential.",
    "evade-on-fire": "Live drives, no shield writes. New own beams or damage trigger a body-cleared lateral jink by default, or an opening burn with direction:away. Uses fresh own fire or a delivered ranged estimate. Return:true restores prior flight/clocks unless superseded; return:false leaves the departure in force.",
    "evade-and-return": "Requires an explicit delivered-threat trigger and all eight finite budget fields. Forecasts departure, saved-route/site return and work cost together; missing return feasibility retains the objective. Rechecks at trigger and return. shield-low offers an optional propulsion-preserving retreat, never a default or a survival guarantee.",
    "excavate-under-fire": "Without bodyId it resumes the hull's current capture site.",
    escort: "Nothing is inferred.", strike: "Nothing is inferred.",
    picket: "Without point/bodyId it keeps the hull's current flight (its current orbit or capture body) with sensors active.",
    "hold-and-defend": "Without point/bodyId it keeps the hull's current flight (its current orbit or capture body) with defensive systems ready.",
    withdraw: "Nothing is inferred.",
    "heat-guard": "Requires a drive. Own drive telemetry only (never the hidden burnout threshold). Fires once per episode when the current flight requests emergencyPower and peak live drive heat ≥ heatAbove: re-issues the same flight with emergencyPower removed from every leg, keeping its start time/progress (capture coupling restarts like any flight re-issue; excavation kept). Validated before applying; when invalid, fallback:coast coasts, otherwise a couldNot receipt names the reason and recovery. Composes with every preset; a commander emergency order re-arms it.",
    "hold-station": "Requires a drive. Sealing installs ordinary station flight, auto lasers if installed, and shields sync-open with lasers even under fire (steady without lasers). No shield-on-fire closure or model wakes. Friendly navigation must be delivered and fresh. No offset or target is inferred; inspect before sealing.",
    "sustained-cover": "Without point/bodyId withdraws away from the latest received beam bearing. shieldFraction defaults .3. Objective/capture hardware requires allowFlightChange:true; narrow authority must permit the withdrawal mode. Departure is withdraw-and-return on capture hulls by default (return after clearSeconds quiet or 300s away to the saved flight/task with its clocks; coupling restarts, excavation kept); return:false leaves the withdrawal standing; a newer commander flight cancels the return.",
    "shield-on-fire": "Needs live shield and laser. All known-width banks face the latest fresh own received bearing (≤30s), preserving width; facing:keep opts out. Auto sync-opens for own pulses. After clearSeconds (default 30) quiet restore exact prior settings. Flight/capture unchanged.",
    "hold-site": "Needs live shield. Flight/capture unchanged. All known-width banks face the latest fresh own received bearing (≤30s), preserving width; facing:keep opts out. Auto sync-opens on armed hulls, steady otherwise. Lowest bank threshold defaults .3. After clearSeconds (default 30) quiet restore exact prior shields. Optional escapeBelow (aggregate, below shieldFraction) adds a lethal-reserve forecast-checked escape (evadeSeconds default 30) with validated return to the saved task; needs a drive and, on capture hulls, allowFlightChange:true.",
    "evade-and-shield": "Omit orders for an instant deterministic program (no Decision1, no model compile). Escape candidates: away from received fire, ±90°, bodyId orbit. Body clearance gates every candidate; delivered-threat separation ranks those clear. Shieldless hulls escape on received fire; shields use shieldMode auto: laser-synchronized on armed hulls, steady otherwise. Explicit steady blocks own pulses. With drives and objective/capture hardware, allowFlightChange:true is required; narrow authority must permit burn. Departure is withdraw-and-return on capture hulls by default (see return); return:false never comes back.",
  };
  // A preset rejected for missing hardware names that hardware and the presets that compile on this hull.
  // One set_captain_orders call may list several hulls with moduleMissions keyed by every listed hull's modules.
  // Each hull receives only the entries for modules it owns; an entry left empty is dropped and reported.
  function projectModuleMissions(request, owned) {
    const out = copy(request), removed = [];
    const filter = (orders, path) => {
      if (!object(orders) || !object(orders.moduleMissions)) return orders;
      const kept = {};
      for (const [id, mission] of Object.entries(orders.moduleMissions))
        if (owned.has(id)) kept[id] = mission; else removed.push({ path: `${path}.moduleMissions`, moduleId: id });
      if (Object.keys(kept).length) orders.moduleMissions = kept; else delete orders.moduleMissions;
      return Object.keys(orders).length ? orders : null;
    };
    const dropped = [];
    if (Array.isArray(out.responses)) out.responses = out.responses.flatMap((r, i) => {
      if (!object(r)) return [r];
      if (r.orders !== undefined && !(r.orders = filter(r.orders, `responses[${i}].orders`))) { dropped.push(`responses[${i}] ${r.id}`); return []; }
      if (object(r.revert) && r.revert.orders !== undefined && !(r.revert.orders = filter(r.revert.orders, `responses[${i}].revert.orders`))) {
        dropped.push(`responses[${i}].revert`); delete r.revert;
      }
      return [r];
    });
    const optionOwner = out.watch || out;
    if (Array.isArray(optionOwner.options)) optionOwner.options = optionOwner.options.flatMap((o, i) => {
      if (!object(o) || o.change === undefined) return [o];
      if (!(o.change = filter(o.change, `options[${i}].change`))) {
        delete o.change;
        if (o.action === undefined) { dropped.push(`options[${i}] ${o.id}`); return []; }
      }
      return [o];
    });
    return { request: out, removed, dropped };
  }
  function moduleMissionKeys(request) {
    const keys = new Set(), add = orders => { if (object(orders) && object(orders.moduleMissions)) Object.keys(orders.moduleMissions).forEach(k => keys.add(k)); };
    for (const r of Array.isArray(request?.responses) ? request.responses : []) if (object(r)) { add(r.orders); if (object(r.revert)) add(r.revert.orders); }
    const options = request?.watch?.options ?? request?.options;
    for (const o of Array.isArray(options) ? options : []) if (object(o)) add(o.change);
    return [...keys];
  }
  function compile(request, ship) {
    try { return compileProgram(request, ship); }
    catch (error) {
      if (!request?.preset || Array.isArray(request.preset) || !error.missingHardware) throw error;
      // Only enrich when the preset itself needs the hardware, not an explicit commander entry.
      try { compileProgram({ preset: request.preset, params: request.params, orders: request.orders }, ship); throw error; }
      catch (own) { if (own === error || !own.missingHardware) throw error; }
      const compatible = presets.filter(name => name !== request.preset && !addOnPresets.includes(name)).filter(name => {
        const params = Object.fromEntries(Object.entries(request.params || {}).filter(([k]) => presetParams(name).includes(k)));
        try {
          const program = compileProgram({ ...request, preset: name, params }, ship);
          return !deterministicPresets.includes(name) || program.responses.length > 0;
        } catch { return false; }
      });
      const conditional = ship.inventory.some(m => m.hp > 0 && m.type === "capture") ?
        reflexPresets(ship, { allowFlightChange: true }).filter(name => !compatible.includes(name) && name !== request.preset)
          .filter(name => { try { compileProgram({ ...request, preset: name, params: { allowFlightChange: true } }, ship); return true; } catch { return false; } }) : [];
      const hint = (compatible.length ? ` Compatible presets for ${ship.id}: ${compatible.join(", ")}.` :
        " No parameter-free preset fits this request.") + (conditional.length ?
        ` With explicit site-departure permission params:{allowFlightChange:true}: ${conditional.join(", ")}.` : "");
      error.message = `${request.preset} needs operational ${error.missingHardware} hardware; ${ship.id} has none.${hint}`;
      error.compatiblePresets = compatible;
      if (conditional.length) error.conditionalPresets = conditional.map(preset => ({ preset, params: { allowFlightChange: true } }));
      const recovery = [];
      if (compatible.length) recovery.push(`Use preset:"${compatible[0]}" (or another listed preset) for ${ship.id}.`);
      if (conditional.length) recovery.push(`Only if site departure is intended, use preset:"${conditional[0]}",params:{allowFlightChange:true} for ${ship.id}.`);
      recovery.push(`Alternatively remove ${ship.id} from ships or author options that use its live hardware.`);
      error.recovery = recovery.join(" ");
      Object.assign(error.issues[0], { message: error.message, compatiblePresets: compatible,
        ...(error.conditionalPresets ? { conditionalPresets: error.conditionalPresets } : {}), recovery: error.recovery });
      throw error;
    }
  }
  function compileContactWatch(ship) {
    const has = type => ship.inventory.some(m => m.hp > 0 && m.type === type);
    const defensive = has("shield") && has("laser");
    // Keep briefing text independent of the installed trigger policy and its clocks.
    return compile({
      orders: defaultOrders,
      authority: { flightModes: has("drive") ? ["coast", "burn"] : [],
        systems: ["shield", "sensor"].filter(has), communicate: true,
        ...(defensive && { moduleMissions: true, moduleSystems: ["shield"] }) },
      responses: defensive ? compile({ preset: "shield-on-fire" }, ship).responses : [],
      wakeWhen: [
        { id: "contact-watch-fire", condition: { type: "incoming-beams" } },
        { id: "contact-watch-damage", condition: { type: "hp-loss", amount: 1 } },
        { id: "contact-watch-close", condition: { type: "contact-within", rangeKm: 160, maxAgeSeconds: 10 } },
      ],
    }, ship);
  }
  const isContactWatch = program => program?.watch?.wakeWhen?.some(wake => wake.id === "contact-watch-fire") === true;
  function reflexPresets(ship, { allowFlightChange = false } = {}) {
    return deterministicPresets.filter(preset => !addOnPresets.includes(preset)).filter(preset => {
      const params = allowFlightChange && presetParams(preset).includes("allowFlightChange") ? { allowFlightChange: true } : {};
      try { return compileProgram({ preset, params }, ship).responses.length > 0; } catch { return false; }
    });
  }
  function liveCoverage(program, ship) {
    if (!program?.authority) return { prepared: 0, eligible: 0, unavailable: [], degraded: false };
    if (!Array.isArray(program.authority.flightModes) || !Array.isArray(program.authority.systems))
      return { prepared: program.responses?.length ?? null, eligible: null, unavailable: [], degraded: false,
        status: "unavailable", reason: "effective-authority-not-published" };
    const projection = projectAuthority(program, ship);
    const unavailable = projection.removedEntries.map(row => ({ ...row,
      source: program.entrySources?.[row.kind]?.[row.id] || "authored",
      status: "hardware-ineligible" }));
    return { prepared: program.responses?.length || 0, eligible: projection.program.responses.length,
      degraded: unavailable.length > 0, unavailable,
      unsupportedAuthority: { flightModes: projection.removedModes, systems: projection.removedSystems } };
  }
  function damageReport(ship, report = null) {
    const monitor = ship.captainReview?.reactions || {};
    const carried = Object.values(monitor.carriedHistory || {});
    return { observed: { since: monitor.damageSince ?? null, hpLost: monitor.hpLoss || 0,
      lastAt: monitor.lastDamageEvidenceAt ?? null, lastAtBasis: monitor.lastDamageEvidenceBasis ?? null },
      window: report ? { start: report.startTime, end: report.endTime,
        hpLost: Array.isArray(report.hardwareLoss) ? report.hardwareLoss.filter(l => l.shipIdAtStart === ship.id)
          .reduce((n, l) => n + (l.hpLost || 0), 0) : null } : null,
      carriedHistory: { label: "Carried history, not new damage", rows: carried.slice(0, 4), omitted: Math.max(0, carried.length - 4) },
      basis: "Observed loss uses receiver ownership intervals; commander-window loss uses shipIdAtStart in the same execution ledger. Transferred pre-existing damage is not a new hit." };
  }
  function compileProgram(request, ship) {
    if (request.briefing !== undefined) text(request.briefing, "briefing", 1000);
    if (request.briefing !== undefined && Object.keys(request).every(key => ["ships", "snapshotId", "draftId", "briefing"].includes(key)))
      return { ...copy(ship.captain?.program || standingOrders()), briefing: request.briefing };
    if (request.mode === "hold" && request.orders === undefined)
      request = { ...request, orders: holdOrders };
    const watchFields = ["options", "wakeWhen", "points", "decisionSeconds", "reserveDecisions", "reserveSignals"];
    const inlineWatch = request.watch !== undefined, legacyWatch = watchFields.some(key => request[key] !== undefined);
    if (inlineWatch) {
      if (!object(request.watch) || Object.keys(request.watch).some(key => !watchFields.includes(key)))
        invalid("watch", "Use an MD-1 watch with options, wakeWhen, points, decisionSeconds, reserveDecisions or reserveSignals.");
      if (legacyWatch)
        invalid("watch", "Use either watch or top-level watch fields, not both.");
      request = { ...request, ...request.watch };
    }
    const reflexOnly = request.mode !== "hold" && request.orders === undefined && !request.preset && (inlineWatch || legacyWatch ||
      (request.doctrines?.length || Array.isArray(request.responses) && request.responses.length > 0) &&
      (!request.options?.length && !request.wakeWhen?.length || request.doctrines?.length));
    const names = components(request), multi = Array.isArray(request.preset);
    if (multi && (!names.length || names.length > 4 || new Set(names).size !== names.length ||
        names.some(name => !deterministicPresets.includes(name))))
      invalid("preset", "Use 1–4 distinct deterministic presets; prose/watch presets require a single preset.");
    if (multi && (!object(request.params || {}) || Object.keys(request.params || {}).some(name => !names.includes(name))))
      compositionError(ship, "params", names, "Array presets require params keyed by preset name, not shared parameter keys.");
    const deterministic = reflexOnly || names.length > 0 && names.every(name => deterministicPresets.includes(name)) && request.orders === undefined;
    if (deterministic) request = { ...request, orders: reflexOnly ? reflexOrders : deterministicOrders(request) };
    text(request.orders, "orders", 4000);
    const reviewSeconds = request.reviewSeconds ?? 15;
    if (!Number.isFinite(reviewSeconds) || reviewSeconds < 5 || reviewSeconds > 600 ||
        Math.abs(reviewSeconds * 20 - Math.round(reviewSeconds * 20)) > 1e-7)
      invalid("reviewSeconds", "Use 5–600 seconds in 0.05-second steps; default 15.");
    const bases = names.map(name => ({ name, params: multi ? request.params?.[name] || {} : request.params || {},
      base: preset(name, multi ? request.params?.[name] || {} : request.params || {}, ship) }));
    const writers = new Map();
    for (const { name, base } of bases) {
      const fields = new Set(base.responses.flatMap(r => [
        ...(r.evasion || r.escape || r.cover || r.launch || r.laneClearance || r.protectedTerminal || r.mutualAid ||
          r.pickupEscape?.allowFlightChange || r.orders.flight ? ["flight"] : []),
        ...(r.ranging ? ["systems.sensor"] : []), ...(r.steadyShield ? ["systems.shield"] : []),
        ...(r.protectedTerminal ? systems.filter(type => ship.inventory.some(m => m.hp > 0 && m.type === type)).map(type => `systems.${type}`) : []),
        ...(r.fireQuality || r.coldHunter ? ["systems.laser",
          ...((r.fireQuality || r.coldHunter).sensorModuleIds?.length ? ["systems.sensor"] : []),
          ...(r.fireQuality?.lateral ? ["flight"] : [])] : []),
        ...Object.keys(r.orders.systems || {}).map(type => `systems.${type}`),
      ]));
      const patch = presetPatch(name, bases.find(b => b.name === name).params, ship);
      if (patch?.flight) fields.add("flight");
      for (const type of Object.keys(patch?.systems || {})) fields.add(`systems.${type}`);
      for (const field of fields) {
        if (writers.has(field)) compositionError(ship, field, [writers.get(field), name],
          `Presets ${writers.get(field)} and ${name} both write ${field}; choose one writer or author explicit responses.`);
        writers.set(field, name);
      }
    }
    const base = Object.fromEntries(["options", "wakeWhen", "responses"].map(field => [field, bases.flatMap(b => b.base[field] || [])]));
    // Explicit entries add to a preset's entries; an explicit entry with the same id replaces the preset one.
    const merged = field => copy([...base[field].filter(e => !(request[field] || []).some(r => r?.id === e.id)), ...(request[field] || [])]);
    const watch = { options: merged("options"), wakeWhen: merged("wakeWhen"),
      ...Object.fromEntries(watchFields.slice(2).filter(key => request[key] !== undefined).map(key => [key, copy(request[key])])) };
    validateWatch(watch);
    const live = (ship.inventory || []).filter(m => m.hp > 0), has = type => live.some(m => m.type === type);
    const authority = copy(request.authority || {
      flightModes: modes.filter(m => m === "coast" || has("drive") &&
        (m !== "capture" || has("capture")) && (m !== "strike" || has("warhead"))),
      systems: systems.filter(has), moduleMissions: true, communicate: true, separate: true, amendOrders: true });
    const scoped = names.length > 0 && !request.authority;
    const savedModeAuthority = request.responses?.length || watch.options.length || bases.some(({ name, params }) =>
      name !== "escape-on-pickup" && (name === "withdraw-on-fire" ? params.return === true :
        name !== "evade-on-fire" || params.return !== false));
    const includeSavedModes = () => {
      for (const leg of [ship.flight, ...(ship.flight?.legs || [])].filter(Boolean))
        if ((leg.mode === "coast" || has("drive")) &&
            (leg.mode !== "capture" || has("capture")) &&
            (leg.mode !== "strike" || has("warhead")) && !authority.flightModes.includes(leg.mode))
          authority.flightModes.push(leg.mode);
    };
    if (scoped) {
      Object.assign(authority, { flightModes: [], systems: [], moduleMissions: false,
        communicate: false, separate: false, amendOrders: false });
      for (const { name, params } of bases) union(authority, presetPatch(name, params, ship) || {});
      for (const r of merged("responses")) {
        if (r.evasion?.budget) authority.evasion = authority.evasion ?
          intersect({ ...authority, evasion: authority.evasion }, { ...authority, evasion: r.evasion.budget }).evasion :
          copy(r.evasion.budget);
        union(authority, r.orders || {});
        for (const id of Object.keys(r.orders?.moduleMissions || {})) {
          const type = live.find(m => m.id === id)?.type;
          if (systems.includes(type) && !authority.systems.includes(type)) authority.systems.push(type);
        }
        if (r.ranging) mergeAuthority(authority, { flightModes: [], systems: ["sensor"], moduleMissions: true });
        if (r.fireQuality || r.coldHunter) mergeAuthority(authority, {
          flightModes: r.fireQuality?.lateral ? ["burn"] : [],
          systems: ["laser", ...((r.fireQuality || r.coldHunter).sensorModuleIds?.length ? ["sensor"] : [])],
          moduleMissions: true });
        if (r.steadyShield || r.shieldFacing || r.cover)
          mergeAuthority(authority, { flightModes: [], systems: ["shield"], moduleMissions: true });
        if (r.payloadDefense) mergeAuthority(authority, { flightModes: [],
          systems: ["laser", "shield"].filter(type => r.payloadDefense[type] && has(type)), moduleMissions: true });
        if (r.protectedTerminal) mergeAuthority(authority, { flightModes: [], systems: systems.filter(has), moduleMissions: true });
        if (r.evasion || r.escape || r.laneClearance || r.protectedTerminal || r.payloadDefense?.evade)
          mergeAuthority(authority, { flightModes: ["burn"], systems: [] });
        if (r.launch) mergeAuthority(authority, { flightModes: ["strike"], systems: [] });
        if (r.pickupEscape?.allowFlightChange) mergeAuthority(authority, { flightModes: ["escape"], systems: [] });
        if (r.cover?.withdrawal) union(authority, { flight: r.cover.withdrawal });
        if (r.heatGuard) union(authority, { flight: ship.flight || { mode: "coast" } });
        if (r.mutualAid) mergeAuthority(authority, { flightModes: ["coast", "orbit", "station"],
          systems: [], dock: true, communicate: true });
      }
      if (savedModeAuthority && authority.flightModes.length && has("drive")) {
        // A withdrawal can restore the assigned route or a forecast-admitted objective repair.
        includeSavedModes();
        mergeAuthority(authority, { flightModes: ["coast", "orbit"], systems: [] });
      }
    }
    if (request.orders === defaultCaptainOrders) {
      Object.assign(authority, { flightModes: [], moduleMissions: false, separate: false, amendOrders: false });
      if (!request.authority) authority.systems = authority.systems.filter(type => type !== "laser");
    }
    if (authority.amendOrders === undefined) authority.amendOrders = true;
    if (!object(authority) || !Array.isArray(authority.flightModes) || !Array.isArray(authority.systems) ||
        Object.keys(authority).some(k => !["flightModes", "systems", "moduleMissions", "moduleSystems", "communicate", "separate", "dock", "amendOrders", "evasion"].includes(k)) ||
        authority.moduleSystems !== undefined && (!Array.isArray(authority.moduleSystems) ||
          authority.moduleSystems.some(type => !["drive", ...systems, "capture", "warhead"].includes(type))) ||
        authority.evasion !== undefined && evasionBudgetProblem(authority.evasion) ||
        ["moduleMissions", "communicate", "separate", "dock", "amendOrders"].some(k => authority[k] !== undefined && typeof authority[k] !== "boolean"))
      invalid("authority", "Supply flightModes and systems arrays, optional boolean permissions and a complete finite evasion budget.");
    for (const o of request.authority ? [] : watch.options) {
      if (o.action) mergeAuthority(authority, actionAuthority(o.action));
      else if (o.change) union(authority, o.change);
    }
    if (scoped && savedModeAuthority && authority.flightModes.length && has("drive")) {
      includeSavedModes();
      mergeAuthority(authority, { flightModes: ["coast", "orbit", "station", "sequence"], systems: [] });
    }
    if (scoped) authority.moduleSystems = [...new Set([...authority.systems,
      ...merged("responses").flatMap(r => Object.keys(r.orders?.moduleMissions || {})
        .map(id => live.find(m => m.id === id)?.type).filter(Boolean)),
      ...merged("responses").flatMap(r => r.orders?.resetModuleMissions || []),
      ...watch.options.flatMap(o => o.action ? actionAuthority(o.action).moduleSystems || [] :
        [...Object.keys(o.change?.moduleMissions || {}).map(id => live.find(m => m.id === id)?.type).filter(Boolean),
          ...(o.change?.resetModuleMissions || [])]),
      ...(authority.flightModes.includes("capture") ? ["capture"] : [])])];
    if (authority.flightModes.some(m => !modes.includes(m)) || authority.systems.some(s => !systems.includes(s)))
      invalid("authority", "Use known flight modes and ship systems.");
    for (const response of base.responses) {
      if (response.mutualAid && !commands().permittedResponse(authority, "mutualAid"))
        invalid("authority", "mutual-aid requires dock:true, communicate:true and coast/station recovery authority.", ship.id);
      const required = response.pickupEscape?.allowFlightChange ? "escape" :
        response.evasion || response.escape || response.payloadDefense?.evade || response.protectedTerminal ? "burn" : response.cover?.withdrawal?.mode;
      if (required && !authority.flightModes.includes(required))
        invalid("authority.flightModes", `${request.preset} requires ${required} authority. Add '${required}' to authority.flightModes or use hold-site to preserve flight.`, ship.id);
    }
    if (request.responses !== undefined && !Array.isArray(request.responses)) invalid("responses", "Supply an array of prepared responses.");
    if (request.mode !== undefined && !["auto", "hold"].includes(request.mode))
      invalid("mode", "Omit mode for active officers, or use hold (commander only; reflexes remain).");
    const briefing = request.briefing ?? ship.captain?.fleetDirective?.program?.briefing ?? ship.captain?.program?.briefing;
    const program = { orders: request.orders, ...(request.mode === "hold" ? { mode: "hold" } : {}), reviewSeconds: deterministic && request.reviewSeconds === undefined ? 5 : reviewSeconds,
      ...(briefing ? { briefing } : {}),
      ...(request.doctrines ? { doctrines: copy(request.doctrines), doctrine: request.doctrine,
        ...(request.doctrineDwellSeconds !== undefined ? { doctrineDwellSeconds: request.doctrineDwellSeconds } : {}) } : {}),
      responses: merged("responses"), authority, authoritySource: request.authority ? "explicit" : scoped ? "preset-scoped" : "own-hardware-default", fallback: "continue",
      ...(request.mode === "hold" || deterministic && !watch.options.length && !watch.wakeWhen.length &&
        watch.reserveDecisions === undefined && watch.reserveSignals === undefined ? {} : { watch }),
      entrySources: Object.fromEntries(["responses", "options", "wakeWhen"].map(field => [field,
        Object.fromEntries(merged(field).map(entry => [entry.id, (request[field] || []).some(e => e.id === entry.id) ?
          "commander/explicit" : `preset:${bases.find(b => b.base[field]?.some(e => e.id === entry.id)).name}`]))])),
      ...(request.preset ? { preset: copy(request.preset), presetParameters: Object.fromEntries(bases.map(b =>
        [b.name, normalizedParameters(b.name, b.params, ship, b.base)])) } : {}) };
    for (const [i, w] of watch.wakeWhen.entries()) if (w.authority && !subset(w.authority, authority))
      invalid(`watch.wakeWhen[${i}].authority`, "A wake limit may only narrow program authority.");
    for (const [i, response] of program.responses.entries()) validateStrikePolicy(response, `responses[${i}].strikePolicy`);
    if (CaptainDoctrineMod && program.doctrines) CaptainDoctrineMod.validate(program);
    return validateHardware(program, ship);
  }
  function presetPatch(name, params, ship) {
    if (Array.isArray(name)) {
      const patches = name.map(n => presetPatch(n, params[n] || {}, ship)).filter(Boolean);
      return patches.length ? patches.reduce((out, p) => ({ ...out, ...p, systems: { ...out.systems, ...p.systems },
        moduleMissions: { ...out.moduleMissions, ...p.moduleMissions } }), {}) : null;
    }
    if (name === "cold-hunter") {
      const c = preset(name, params, ship).responses[0].coldHunter;
      return { moduleMissions: Object.fromEntries(c.moduleIds.map(id => [id, { enabled: false }])),
        ...(c.sensorModuleIds?.length ? reflexEngine().sensorOrders(ship, c.sensorModuleIds, { active: false }) : {}) };
    }
    if (name !== "hold-station") return name === "shield-on-fire" || name === "hold-site" &&
      ship.inventory.some(m => m.hp > 0 && m.type === "laser") ? { systems: { shield: defensiveShield(params, ship) } } : null;
    preset(name, params, ship);
    const has = type => ship.inventory.some(m => m.hp > 0 && m.type === type);
    return { flight: { mode: "station", ...(params.bodyId ? { bodyId: params.bodyId } : { shipId: params.friendlyId }),
      offset: copy(params.offset) }, systems: {
      ...(has("laser") ? { laser: { enabled: true, mode: "auto", firePolicy: "standard", priority: params.priority ?? "time-to-impact",
        targetId: null, targetIds: null } } : {}),
      ...(has("shield") ? { shield: has("laser") ? copy(shieldOnFireBase) : { enabled: true, strategy: "steady" } } : {}) } };
  }
  function compositionError(ship, field, names, message) {
    const issue = { code: "CAPTAIN_PRESET_CONFLICT", shipId: ship.id, path: field, presets: names, message,
      recovery: "Keep one writer per field; compose disjoint deterministic presets with per-preset params, then validate and seal.",
      ...(field !== "params" ? { conflictingPreset: names[1] } : {}) };
    throw Object.assign(new Error(message), { code: "CAPTAIN_PROGRAM", field, issues: [issue], recovery: issue.recovery });
  }
  function normalizedParameters(name, params, ship, base) {
    if (name === "withdraw-on-fire" || name === "escape-on-pickup") {
      const capture = ship.inventory.some(m => m.type === "capture" && m.hp > 0);
      const defaults = name === "withdraw-on-fire" ? { minHpLoss: .01, shieldBasis: "aggregate", evadeSeconds: 60,
        allowFlightChange: !capture, whileExtracting: capture ? "never" : "any", return: false } : { allowFlightChange: true };
      return { values: { ...defaults, ...params }, defaults: Object.keys(defaults).filter(key => !Object.hasOwn(params, key)) };
    }
    if (name === "extractor-evac" || name === "armed-escort") return name === "armed-escort" ? { values: {}, defaults: [] } :
      { values: { allowFlightChange: false, ...params }, defaults: Object.hasOwn(params, "allowFlightChange") ? [] : ["allowFlightChange"] };
    const dynamic = base.responses.find(r => r.evasion || reflexEngine().kind(r));
    const values = dynamic ? copy(dynamic.evasion || dynamic[reflexEngine().kind(dynamic)]) :
      name === "hold-site" ? { shieldFraction: .3, shieldBasis: "lowest", clearSeconds: 30, shieldMode: "auto", facing: "incoming",
        ...(params.escapeBelow !== undefined ? { evadeSeconds: 30, allowFlightChange: false } : {}), ...params } :
      name === "shield-on-fire" ? { clearSeconds: 30, shieldMode: "auto", facing: "incoming", ...params } :
      name === "evade-and-shield" || name === "sustained-cover" ? { shieldFraction: .3, shieldBasis: "weakest", reserveSeconds: 30, clearSeconds: 30,
        evadeSeconds: 60, ...(name === "evade-and-shield" ? { shieldMode: "auto" } : {}), allowFlightChange: false, ...params,
        return: copy(base.responses.find(r => r.cover?.return || r.escape?.return)?.cover?.return ??
          base.responses.find(r => r.escape?.return)?.escape?.return ?? false) } :
      name === "hold-station" ? { priority: "time-to-impact", ...params } :
      name === "heat-guard" ? { heatAbove: 1, fallback: "none", ...params } :
      name === "mutual-aid" ? copy(base.responses[0].mutualAid) : copy(params);
    if (params.preserveWorkerId !== undefined)
      Object.assign(values, { preserveWorkerId: params.preserveWorkerId,
        whileExtracting: ship.id === params.preserveWorkerId ? "hold" : "depart" });
    const defaults = Object.keys(values).filter(key => !Object.hasOwn(params, key));
    if (values.shieldMode === "auto") values.shieldMode = defensiveShield(values, ship).strategy;
    return { values, defaults };
  }
  function validateRearm(r, path) {
    const c = r.rearm;
    if (c === undefined) return;
    if (!object(c) || !Object.keys(c).length ||
        Object.keys(c).some(k => !["shieldAtLeast", "shieldBasis", "cooldownSeconds"].includes(k)))
      invalid(path, "Use rearm:{shieldAtLeast?,shieldBasis?,cooldownSeconds?}.");
    if (c.shieldAtLeast !== undefined && !(Number.isFinite(c.shieldAtLeast) && c.shieldAtLeast > 0 && c.shieldAtLeast <= 1))
      invalid(path + ".shieldAtLeast", "Use a shield fraction in (0,1].");
    if (c.shieldBasis !== undefined && (c.shieldAtLeast === undefined || !shieldBases.includes(c.shieldBasis)))
      invalid(path + ".shieldBasis", "shieldBasis needs shieldAtLeast and a known basis.");
    if (c.cooldownSeconds !== undefined && !(Number.isFinite(c.cooldownSeconds) && c.cooldownSeconds >= 1 && c.cooldownSeconds <= 600))
      invalid(path + ".cooldownSeconds", "Use 1–600 seconds.");
    if (c.shieldAtLeast === undefined && c.cooldownSeconds === undefined)
      invalid(path, "Specify shieldAtLeast or cooldownSeconds.");
    if (r.cover) invalid(path, "Sustained cover manages its own recovery phases.");
  }
  function rearmPolicy(r) {
    return r.rearm || (r.when === "shield-low" ?
      { shieldAtLeast: Math.min(1, r.shieldBelow + .05), shieldBasis: r.shieldBasis || "aggregate" } : null);
  }
  function rearmLabel(r) {
    if (r.ranging) return `${r.ranging.cooldown} s cooldown; ${r.ranging.maxCount === null ?
      "no lifetime activation cap" : `${r.ranging.maxCount} activations maximum`}`;
    const c = rearmPolicy(r);
    return c ? [c.shieldAtLeast !== undefined ? `${c.shieldBasis || "aggregate"} shield < ${c.shieldAtLeast} → ≥ ${c.shieldAtLeast}` : null,
      c.cooldownSeconds ? `${c.cooldownSeconds} s after response (not shield recharge)` : null].filter(Boolean).join(" and ") :
      r.when === "shield-draining" ? `time-to-empty ≥ ${r.secondsToEmpty} s or no drain` :
        r.when === "coverage-loss" ? "coverage recovers or pressure clears" :
          r.when === "contact-band" ? "band condition clears (20% hysteresis)" : "next new event";
  }
  // Called after legacy episode predicates: readiness is sticky until the next accepted firing.
  // An explicit policy replaces the default clear condition; cooldown-only can repeat while low.
  function refreshResponseReadiness(program, latched, at, reserve, changed, triggered) {
    for (const r of program.responses) {
      const last = latched[r.id], policy = rearmPolicy(r);
      if (!last || !Number.isFinite(last.at) || !policy) continue;
      const fraction = policy.shieldAtLeast === undefined ? null : reserve(policy.shieldBasis)?.fraction;
      if (Number.isFinite(fraction) && fraction < policy.shieldAtLeast - 1e-12) last.rearmSawUnmet = true;
      const ready = last.rearmedAt >= last.at || (!policy.cooldownSeconds || at - last.at >= policy.cooldownSeconds - 1e-8) &&
        (policy.shieldAtLeast === undefined || last.rearmSawUnmet && fraction >= policy.shieldAtLeast - 1e-12);
      last.rearmPending = !ready;
      if (ready) last.rearmedAt ??= at;
      const key = { "shield-low": "shieldLow", "shield-draining": "shieldDrain",
        "coverage-loss": "coverageLow", "contact-band": "bandMet" }[r.when];
      if (key) last[key] = !ready;
      if (ready && key && triggered(r) && !changed.includes(r.when)) changed.push(r.when);
    }
  }
  function noteResponseFiring(response, last, own, rules) {
    const policy = response && rearmPolicy(response);
    if (!policy || !last) return;
    last.rearmPending = true;
    last.rearmSawUnmet = policy.shieldAtLeast === undefined ||
      (shieldReserve(own, rules, policy.shieldBasis)?.fraction ?? 1) < policy.shieldAtLeast - 1e-12;
  }
  function bindActions(program, packet, authorize, safety = CaptainSafetyMod ?
    CaptainSafetyMod.check : null) {
    const actions = [], omitted = [], own = packet.own, live = own.inventory.filter(m => m.hp > 0);
    const { samePolicyFields, moduleSettings, mergeMission } = commands();
    const fieldsMatch = (patch, current) => Object.entries(patch).every(([field, value]) =>
      samePolicyFields(value, current?.[field]));
    const customMission = m => m.mission != null && !samePolicyFields(m.mission, own.systems?.[m.type]);
    const hooks = { contacts: packet.contacts || [], friendly: packet.intelligence?.friendly || [],
      points: program.watch?.points || [], beams: own.incomingBeams?.groups || [] };
    const unavailable = reason => { throw Object.assign(new Error(reason), { bindingReason: reason }); };
    const pose = (value, layer = own.layer) => {
      const age = packet.time - value?.epoch;
      if (!value || value.layer !== layer || ![value.x, value.y, value.vx, value.vy, age].every(Number.isFinite) || age < 0 || age > 30)
        unavailable("fresh-same-layer-navigation-unavailable");
      return { ...value, x: value.x + value.vx * age, y: value.y + value.vy * age };
    };
    const contact = ref => {
      if (ref === "nearestContact") {
        const candidates = hooks.contacts.filter(c => c.kind !== "friendly" && c.kind !== "bearing")
          .flatMap(c => { try { return [pose(c)]; } catch { return []; } })
          .sort((a, b) => Math.hypot(a.x - own.x, a.y - own.y) - Math.hypot(b.x - own.x, b.y - own.y) || String(a.id).localeCompare(String(b.id)));
        return candidates[0] || unavailable("enemy-track-unavailable");
      }
      if (ref.startsWith("nearestBand:")) {
        const ids = new Set(contactBandMatches({ band: ref.slice(12), minConfidence: .5, maxAgeSeconds: 30 }, hooks.contacts, own, packet.time));
        const candidates = hooks.contacts.filter(c => ids.has(c.id) && c.kind !== "bearing")
          .flatMap(c => { try { return [pose(c)]; } catch { return []; } })
          .sort((a, b) => Math.hypot(a.x - own.x, a.y - own.y) - Math.hypot(b.x - own.x, b.y - own.y) || String(a.id).localeCompare(String(b.id)));
        return candidates[0] || unavailable("band-track-unavailable");
      }
      const c = hooks.contacts.find(c => c.id === ref.slice(8));
      if (c?.kind === "bearing") unavailable("ranged-contact-unavailable");
      return pose(c);
    };
    const beam = () => {
      const groups = hooks.beams.filter(g => Number.isFinite(g.bearing) && packet.time - g.lastAt >= 0 && packet.time - g.lastAt <= 30)
        .sort((a, b) => b.lastAt - a.lastAt || a.bearing - b.bearing);
      return groups[0] || unavailable("incoming-bearing-unavailable");
    };
    const body = id => own.layer === 0 && packet.bodies.find(b => b.id === id) || unavailable("same-layer-public-body-unavailable");
    const destination = ref => {
      if (ref.startsWith("body:")) return { mode: "orbit", bodyId: body(ref.slice(5)).id };
      const p = hooks.points.find(p => p.id === ref.slice(6) && p.layer === own.layer);
      if (!p) unavailable("same-layer-fleet-point-unavailable");
      return { mode: "waypoint", point: { x: p.x, y: p.y, vx: p.vx, vy: p.vy, layer: p.layer } };
    };
    const friendly = id => pose(hooks.friendly.find(f => f.id === id));
    const fire = (mission, optionId, moduleId = "system") => {
      if (mission?.enabled === false) return;
      if (mission && Object.keys(mission).every(key => key === "enabled")) return;
      const targets = mission?.targetIds || (mission?.targetId ? [mission.targetId] : null);
      const candidates = hooks.contacts.filter(c => (!targets || targets.includes(c.id)) &&
        (c.ownerId === undefined || c.ownerId === own.id));
      const forecast = c => c.fireControlByPolicy?.[mission?.firePolicy || own.systems?.laser?.firePolicy || "standard"] || c.fireControl;
      const resolved = packet.optionFireControl?.[optionId]?.[moduleId];
      if (!(resolved ? resolved.eligible : candidates.some(c => forecast(c)?.eligible === true))) {
        const reasons = resolved?.reasons || [...new Set(candidates.flatMap(c => forecast(c)?.reasons || []))].sort();
        unavailable("fire-control:" + (reasons.join(",") || "forecast-unavailable"));
      }
    };
    const concreteHooks = orders => {
      for (const flight of orders.flight?.mode === "sequence" ? orders.flight.legs : [orders.flight]) {
        if (!flight) continue;
        if (flight.contactId) contact("contact:" + flight.contactId);
        if (flight.shipId) friendly(flight.shipId);
        if (flight.bodyId) body(flight.bodyId);
      }
      for (const mission of [...Object.values(orders.systems || {}), ...Object.values(orders.moduleMissions || {})]) {
        if (mission?.bodyId) body(mission.bodyId);
        if (mission?.targetId) {
          if (packet.bodies.some(b => b.id === mission.targetId)) body(mission.targetId);
          else contact("contact:" + mission.targetId);
        }
      }
      if (orders.flight?.point?.layer !== undefined && orders.flight.point.layer !== own.layer)
        unavailable("same-layer-fleet-point-unavailable");
    };
    const changeFor = a => {
      const verb = a.verb;
      if (verb === "evade") {
        const c = a.from === "bearing:incoming" ? null : contact(a.from);
        const heading = c ? Math.atan2(own.y - c.y, own.x - c.x) : beam().bearing + Math.PI;
        return { flight: CaptainSafetyMod ? CaptainSafetyMod.evasionPlan(packet,
          { heading, duration: a.seconds ?? 60 }).flight :
          { mode: "burn", heading, power: 1, duration: a.seconds ?? 60 } };
      }
      if (["break-off", "rendezvous"].includes(verb)) return { flight: { ...destination(a.to),
        ...(a.altitude !== undefined ? { altitude: a.altitude } : {}) } };
      if (verb === "abandon-capture") return { flight: { mode: "coast" },
        moduleMissions: Object.fromEntries(live.filter(m => m.type === "capture").map(m => [m.id, null])) };
      if (verb === "resume-capture") {
        const original = packet.fleetDirective?.flight, last = original?.mode === "sequence" ?
          original.legs.findLast(f => f.mode === "capture") : original;
        const id = a.site === "current" ? own.captureTarget?.bodyId || own.extraction?.bodyId || last?.bodyId : a.site.slice(5);
        return { flight: { mode: "capture", bodyId: body(id).id } };
      }
      if (["hold-fire", "weapons-free"].includes(verb)) {
        if (verb === "hold-fire") return { systems: { laser: { enabled: false } } };
        if (!a.targets) return { systems: { laser: { enabled: true } } };
        const target = a.targets && a.targets !== "auto" ? contact(a.targets) : null;
        return { systems: { laser: { enabled: true, mode: target ? "track" : "auto",
          firePolicy: "standard", targetId: target?.id || null, targetIds: null } } };
      }
      if (verb === "shield-schedule") {
        if (a.preset === "alternate-pairs") {
          const shields = live.filter(m => m.type === "shield").sort((a, b) => a.id.localeCompare(b.id));
          if (shields.length < 2) unavailable("two-live-shields-required");
          return { moduleMissions: Object.fromEntries(shields.map((m, i) => [m.id, { enabled: true, strategy: "cycle",
            schedule: { period: a.period ?? 2, duty: .5, phase: i % 2 * (a.period ?? 2) / 2 } }])) };
        }
        const facing = a.preset === "facing:incoming" ? { mode: "fixed", heading: beam().bearing } : {};
        return { moduleMissions: Object.fromEntries(live.filter(m => m.type === "shield")
          .map(m => [m.id, { enabled: true, strategy: "steady", ...facing }])) };
      }
      if (verb === "sensor") {
        const target = a.mode === "track" ? a.target : null;
        return { systems: { sensor: { mode: target === "bearing:incoming" ? "fixed" : a.mode,
          ...(a.active !== undefined ? { active: a.active } : {}), ...(a.heading !== undefined ? { heading: a.heading } : {}),
          ...(target ? target === "bearing:incoming" ? { heading: beam().bearing } :
            { targetId: target.startsWith("body:") ? body(target.slice(5)).id : contact(target).id } : {}) } } };
      }
      if (verb === "rejoin") {
        const f = friendly(a.ship);
        return { flight: { mode: "waypoint", point: { x: f.x, y: f.y, vx: f.vx, vy: f.vy, layer: own.layer } } };
      }
      if (verb === "screen") {
        const f = friendly(a.ship), c = contact("nearestContact"), angle = Math.atan2(c.y - f.y, c.x - f.x);
        return { flight: { mode: "waypoint", point: { x: f.x + Math.cos(angle) * a.rangeKm,
          y: f.y + Math.sin(angle) * a.rangeKm, vx: f.vx, vy: f.vy, layer: own.layer } } };
      }
      if (verb === "orbit") return { flight: { mode: "orbit", bodyId: body(a.bodyId).id, altitude: a.altitude ?? 80 } };
      if (verb === "intercept") {
        const c = contact(a.target), fast = a.profile && a.profile !== "rendezvous";
        return { flight: { mode: "intercept", contactId: c.id, range: a.rangeKm ?? 100,
          ...(a.profile ? { profile: a.profile } : {}),
          ...(fast ? { horizon: a.horizon ?? 600 } : { approachBearing: Math.atan2(own.y - c.y, own.x - c.x) }) } };
      }
      if (verb === "tail") {
        const c = contact(a.target), angle = Math.atan2(c.vy, c.vx);
        return { flight: { mode: "waypoint", point: { x: c.x - (a.rangeKm ?? 5000) * Math.cos(angle),
          y: c.y - (a.rangeKm ?? 5000) * Math.sin(angle), vx: c.vx, vy: c.vy, layer: own.layer } } };
      }
      if (verb === "point") return { systems: { [a.system]: a.target === "bearing:incoming" ?
        { mode: "fixed", heading: beam().bearing } : { mode: "track",
          targetId: a.target.startsWith("body:") ? body(a.target.slice(5)).id : contact(a.target).id } } };
      unavailable("unsupported-action");
    };
    for (const option of [...(program.watch?.options || [])].sort((a, b) => a.id.localeCompare(b.id))) {
      try {
        if (option.precondition && (option.precondition.type === "incoming-beams" ?
          !hooks.beams.some(g => packet.time - g.lastAt >= 0 && packet.time - g.lastAt <= 30) :
          !evaluate({ watch: { wakeWhen: [{ id: option.id, condition: option.precondition }] } }, packet).length))
          unavailable("precondition-not-met");
        const orders = option.doctrine !== undefined ? { doctrine: option.doctrine } :
          option.action ? changeFor(option.action) : copy(option.change);
        if (option.doctrine !== undefined) {
          if (!(program.doctrines || []).some(d => d.id === option.doctrine)) unavailable("unknown-doctrine");
          const state = own.doctrineState || { active: program.doctrine, switchedAt: own.captainInstalledAt ?? packet.time };
          if (state.active === option.doctrine) unavailable("doctrine-already-active");
          if (packet.time < state.switchedAt + (program.doctrineDwellSeconds ?? 30)) unavailable("doctrine-minimum-dwell");
        }
        const current = own.flight?.mode === "sequence" ? own.flight.legs?.[own.flightProgress?.index ?? 0] : own.flight;
        if (orders.flight?.mode === "capture" && current?.mode === "capture" &&
            orders.flight.bodyId === current.bodyId && !["failed", "complete"].includes(own.flightProgress?.status))
          unavailable("capture-already-active");
        const { startedAt, ...standingFlight } = own.flight || {};
        if (!orders.doctrine && !orders.separations?.length &&
            (!orders.flight || !["failed", "complete"].includes(own.flightProgress?.status) &&
              !(Number.isFinite(startedAt) && packet.time >= startedAt + standingFlight.duration) &&
              samePolicyFields(orders.flight, standingFlight)) &&
            Object.keys(orders).every(key => ["flight", "systems", "moduleMissions", "resetModuleMissions", "separations", "doctrine"].includes(key)) &&
            Object.entries(orders.systems || {}).every(([type, patch]) => {
              const standing = own.systems?.[type];
              if (typeof patch === "boolean") return patch === standing;
              return fieldsMatch(patch, standing) && samePolicyFields(mergeMission(standing, patch), standing) &&
                live.every(m => m.type !== type || !m.mission || fieldsMatch(patch, m.mission) &&
                  samePolicyFields(mergeMission(m.mission, patch), m.mission));
            }) &&
            !(orders.resetModuleMissions || []).some(type => live.some(m => m.type === type && customMission(m))) &&
            Object.entries(orders.moduleMissions || {}).every(([id, patch]) => {
              const module = live.find(m => m.id === id);
              if (!module) return false;
              const { type, captureState } = module;
              if (type === "capture") {
                if (patch === null) return !captureState?.flight &&
                  !(current?.mode === "capture" && (!current.moduleId || current.moduleId === id));
                const { startedAt: start, moduleId, ...task } = captureState?.flight || {};
                const { moduleId: scopedId, ...request } = patch;
                return captureState?.binding?.startsWith("explicit:") && samePolicyFields(request, task);
              }
              const grouped = own.systems?.[type]?.groups?.some(group => group.moduleIds?.includes(id));
              if (patch === null) return !grouped && !customMission(module);
              const mission = module.mission ?? (grouped ? moduleSettings(own, module) : undefined);
              return !!mission && fieldsMatch(patch, mission) && samePolicyFields(mergeMission(mission, patch), mission);
            }))
          unavailable("option-already-active");
        if (!option.action) concreteHooks(orders);
        if (orders.systems?.laser) fire(orders.systems.laser, option.id);
        for (const [id, mission] of Object.entries(orders.moduleMissions || {}))
          if (live.find(m => m.id === id)?.type === "laser" && mission) fire(mission, option.id, id);
        const authority = { flightModes: [], systems: [] };
        if (option.action) mergeAuthority(authority, actionAuthority(option.action)); else union(authority, orders);
        validateHardware({ ...program, responses: [], authority, watch: { options: [option] } }, own);
        authorize(orders);
        const verdict = packet.optionSafety?.[option.id];
        if (verdict) { if (!verdict.clear) unavailable(verdict.reason); }
        else if (orders.flight || orders.separations?.length) {
          if (!safety) unavailable("surface-forecast-unavailable");
          safety(packet, orders);
        }
        actions.push({ verb: "option", target: option.id, axis: CaptainSchema.optionAxis(option),
          description: `${option.label}: choose when ${option.chooseWhen}`,
          decision: { kind: "propose", orders } });
      } catch (error) {
        if (!error.bindingReason && !["CAPTAIN_AUTHORITY", "CAPTAIN_PROGRAM"].includes(error.code)) throw error;
        omitted.push({ id: option.id, reason: error.bindingReason || error.code });
      }
    }
    return { actions, omitted, hooks: ["fresh ranged contacts", "received friendly navigation", "public bodies",
      "fleet points", "own incoming-beam bearings", "own capture site", "live own hardware"] };
  }
  // Escape alternatives: ordered body-clear withdrawal flights resolved from own state and delivered evidence.
  function validateEscape(escape, path = "escape") {
    if (!object(escape) || Object.keys(escape).some(k => !["alternatives", "sustainSeconds", "return", "authoredOnly"].includes(k)) || !Array.isArray(escape.alternatives) ||
        !escape.alternatives.length || escape.alternatives.length > 6)
      invalid(path, "escape needs alternatives: 1–6 ordered entries {from,offset?,seconds?} | {heading,seconds?} | {brake,seconds?} | {to,altitude?}, optional sustainSeconds and optional return.");
    if (escape.authoredOnly !== undefined && typeof escape.authoredOnly !== "boolean")
      invalid(`${path}.authoredOnly`, "authoredOnly is boolean; true forbids derived candidate headings.");
    const returnIssue = returnProblem(escape.return);
    if (returnIssue) invalid(`${path}.return`, returnIssue);
    if (escape.sustainSeconds !== undefined && !(Number.isFinite(escape.sustainSeconds) && escape.sustainSeconds >= 0 && escape.sustainSeconds <= 600))
      invalid(`${path}.sustainSeconds`, "sustainSeconds is 0–600: total escape time renewed while own hardware still receives beams (default 180; 0 = one burn).");
    for (const [i, a] of escape.alternatives.entries()) {
      const at = `${path}.alternatives[${i}]`, kinds = object(a) ? ["from", "heading", "brake", "to"].filter(k => a[k] !== undefined) : [];
      if (kinds.length !== 1) invalid(at, "Each alternative has exactly one of from, heading, brake or to.");
      const allowed = { from: ["from", "offset", "seconds"], heading: ["heading", "seconds"], brake: ["brake", "seconds"], to: ["to", "altitude"] }[kinds[0]];
      const extra = Object.keys(a).filter(k => !allowed.includes(k));
      if (extra.length) invalid(at, `${kinds[0]} alternatives accept only ${allowed.join(", ")}.`);
      if (a.from !== undefined && !["bearing:incoming", "nearestContact"].includes(a.from)) invalid(`${at}.from`, "Use bearing:incoming or nearestContact.");
      if (a.offset !== undefined && !(Number.isFinite(a.offset) && Math.abs(a.offset) <= Math.PI)) invalid(`${at}.offset`, "offset is radians in [-π,π].");
      if (a.heading !== undefined && !Number.isFinite(a.heading)) invalid(`${at}.heading`, "heading is finite world radians.");
      for (const key of ["brake", "to"]) if (a[key] !== undefined && (typeof a[key] !== "string" || !/^body:.{1,100}$/.test(a[key])))
        invalid(`${at}.${key}`, `${key} must be body:<public body ID>.`);
      if (a.seconds !== undefined && !(Number.isFinite(a.seconds) && a.seconds >= 1 && a.seconds <= 600)) invalid(`${at}.seconds`, "seconds is 1–600.");
      if (a.altitude !== undefined && !(Number.isFinite(a.altitude) && a.altitude > 0 && a.altitude <= 100000)) invalid(`${at}.altitude`, "altitude is (0,100000] km.");
    }
    return escape;
  }
  // Withdraw-and-return: after an escape/withdrawal flight the engine restores the flight (with its clocks)
  // that was installed when the response departed, once quiet (and shield) or timeout holds.
  const RETURN_DEFAULTS = { quietSeconds: 30, maxAwaySeconds: 300 };
  const RETURN_LIMITS = { maxPauseSeconds: [0, 86400], maxCouplingLossSeconds: [0, 3600],
    maxContestExposureSeconds: [0, 86400], maxObjectiveDelaySeconds: [0, 86400], returnBy: [0, Infinity] };
  function returnLimits(spec) {
    return Object.fromEntries(Object.keys(RETURN_LIMITS).filter(key => spec?.[key] !== undefined).map(key => [key, spec[key]]));
  }
  function returnProblem(spec) {
    if (spec === undefined) return null;
    const usage = "return accepts quietSeconds:5–600, shieldAtLeast:(0,1], shieldBasis, maxAwaySeconds:30–1800, and optional maxPauseSeconds/maxContestExposureSeconds/maxObjectiveDelaySeconds:0–86400, maxCouplingLossSeconds:0–3600, returnBy:nonnegative finite simulated epoch.";
    if (!object(spec) || Object.keys(spec).some(k => !["quietSeconds", "shieldAtLeast", "shieldBasis", "maxAwaySeconds", ...Object.keys(RETURN_LIMITS)].includes(k))) return usage;
    for (const [key, [min, max]] of Object.entries(RETURN_LIMITS))
      if (spec[key] !== undefined && (!Number.isFinite(spec[key]) || spec[key] < min || spec[key] > max)) return usage;
    if (spec.quietSeconds !== undefined && !(Number.isFinite(spec.quietSeconds) && spec.quietSeconds >= 5 && spec.quietSeconds <= 600)) return usage;
    if (spec.maxAwaySeconds !== undefined && !(Number.isFinite(spec.maxAwaySeconds) && spec.maxAwaySeconds >= 30 && spec.maxAwaySeconds <= 1800)) return usage;
    if (spec.shieldAtLeast !== undefined && !(Number.isFinite(spec.shieldAtLeast) && spec.shieldAtLeast > 0 && spec.shieldAtLeast <= 1)) return usage;
    if (spec.shieldBasis !== undefined && (spec.shieldAtLeast === undefined || !shieldBases.includes(spec.shieldBasis))) return usage;
    if (Number.isFinite(spec.quietSeconds) && Number.isFinite(spec.maxAwaySeconds) && spec.maxAwaySeconds < spec.quietSeconds) return usage + " maxAwaySeconds must be at least quietSeconds.";
    return null;
  }
  function returnSpec(spec) {
    return spec ? { ...RETURN_DEFAULTS, ...copy(spec) } : null;
  }
  // One line stating exactly what a departing response will do afterwards.
  function returnLabel(spec, departs = true) {
    if (!departs) return "no departure: flight/capture unchanged";
    if (!spec) return "departs; no automatic return (add return:{quietSeconds,shieldAtLeast?,maxAwaySeconds} to come back)";
    const r = returnSpec(spec);
    return `withdraws, then returns to the saved flight/task after ${r.quietSeconds}s without received fire` +
      (r.shieldAtLeast !== undefined ? ` and ${r.shieldBasis || "aggregate"} shield ≥${Math.round(r.shieldAtLeast * 100)}%` : "") +
      `, or after ${r.maxAwaySeconds}s away regardless` +
      (Object.keys(returnLimits(r)).length ? `; forecast limits ${Object.entries(returnLimits(r)).map(([key, value]) => `${key}=${value}${key === "returnBy" ? " epoch" : "s"}`).join(", ")} can force an earlier return; no admitted forecast means no departure` : "") +
      `; a newer flight order cancels the return; unfinished coupling restarts on return (excavation kept)`;
  }
  function validateEvasion(r, path = "evasion") {
    const e = r.evasion, { evasionNumbers, fitsNumber, burnExcess, evasionBurn } = commands();
    if (!object(e) || Object.keys(e).some(k => !["power", "duration", "cooldown", "maxCount", "allowFlightChange", "budget", "direction", "return"].includes(k)) ||
        e.direction !== undefined && !["lateral", "away"].includes(e.direction) ||
        e.return !== undefined && (typeof e.return !== "boolean" || e.return === false && !!e.budget) ||
        !["incoming-beams", "damage", "depletion-under-fire", ...(e.budget ? ["shield-low", "contact-band"] : [])].includes(r.when) ||
        e.budget && evasionBudgetProblem(e.budget, true) || !object(r.orders) || Object.keys(r.orders).length ||
        r.escape || r.cover || r.revert || Object.entries(evasionNumbers).some(([field, limit]) => !fitsNumber(e[field], limit)) ||
        typeof e.allowFlightChange !== "boolean")
      invalid(path, "evasion requires {power:(0,1],duration:1–600,cooldown:1–600,maxCount:1–16,allowFlightChange:boolean,budget?}, when incoming-beams/damage/depletion-under-fire; a complete bounded-return budget also permits shield-low/contact-band. Empty orders; no escape/cover/revert.");
    if (burnExcess(e, e.budget, evasionBurn))
      invalid(`${path}.budget`, `Departure duration ${e.duration}s and power ${e.power} must fit maxBurnSeconds ${e.budget.maxBurnSeconds} and maxPower ${e.budget.maxPower}; narrow the response or explicitly revise the budget.`);
  }
  const depletionDefaults = Object.freeze({ windowSeconds: 15, minReceipts: 2, minFireSeconds: 2,
    moduleLosses: 2, shieldBelow: .2, shieldBasis: "weakest" });
  function validateDepletion(c, path = "depletion") {
    if (!object(c) || Object.keys(c).some(k => !Object.hasOwn(depletionDefaults, k)) ||
        !(Number.isFinite(c.windowSeconds) && c.windowSeconds >= 5 && c.windowSeconds <= 60) ||
        !(Number.isInteger(c.minReceipts) && c.minReceipts >= 1 && c.minReceipts <= 64) ||
        !(Number.isFinite(c.minFireSeconds) && c.minFireSeconds >= 0 && c.minFireSeconds <= c.windowSeconds) ||
        !(c.moduleLosses === null || Number.isInteger(c.moduleLosses) && c.moduleLosses >= 1 && c.moduleLosses <= 64) ||
        !(c.shieldBelow === null || Number.isFinite(c.shieldBelow) && c.shieldBelow >= 0 && c.shieldBelow <= 1) ||
        c.moduleLosses === null && c.shieldBelow === null || !["aggregate", "weakest", "lowest"].includes(c.shieldBasis))
      invalid(path, "Use finite depletion window/receipt/span thresholds and at least one module-loss or shield threshold. See depletion-under-fire preset help.");
  }
  function depletionGate(r, packet, review = {}) {
    const c = r.depletion, state = review.reactions || {};
    if (state.depletionObservedAt === undefined) {
      const projected = state.depletionEvidence?.[r.id];
      if (projected?.at === packet.time && Object.keys(depletionDefaults).every(k => projected.thresholds?.[k] === c[k]))
        return copy(projected);
      return { met: null, reason: projected ? "own-window-needs-current-policy-projection" : "own-loss-window-not-observed",
        scope: "own observed hardware loss and retained received-light receipts; not opposing hardware or fire attribution",
        ...(projected ? { lastEvaluatedAt: projected.at } : {}) };
    }
    const from = packet.time - c.windowSeconds, liveInventory = new Map((packet.own.inventory || []).map(m => [m.id, m]));
    const losses = (state.depletionLosses || []).filter(l => l.at > from && l.at <= packet.time && liveInventory.get(l.id)?.hp <= 0);
    const bins = (state.depletionFire || []).filter(b => b.lastAt > from && b.firstAt >= from && b.lastAt <= packet.time);
    const receipts = bins.reduce((n, b) => n + b.receipts, 0);
    const firstAt = bins.length ? Math.min(...bins.map(b => b.firstAt)) : null;
    const lastAt = bins.length ? Math.max(...bins.map(b => b.lastAt)) : null;
    const span = firstAt === null ? 0 : lastAt - firstAt;
    const reserve = shieldReserve(packet.own, packet.public?.rules || {}, c.shieldBasis)?.fraction ?? null;
    const fire = receipts >= c.minReceipts && span >= c.minFireSeconds;
    return { met: fire && (c.moduleLosses !== null && losses.length >= c.moduleLosses ||
        c.shieldBelow !== null && reserve !== null && reserve <= c.shieldBelow),
      scope: "own observed hardware losses and retained received-light receipts; not opponent attribution",
      observedSince: state.depletionObservedAt, windowSeconds: c.windowSeconds, moduleLosses: losses.length,
      lostModuleIds: losses.slice(0, 8).map(l => l.id), omittedLossIds: Math.max(0, losses.length - 8),
      receiptCountLowerBound: receipts, firstBeamAt: firstAt, lastBeamAt: lastAt, sustainedSeconds: span,
      shieldFraction: reserve, shieldBasis: c.shieldBasis, completeLossWindow: state.depletionObservedAt <= from,
      rearm: "threshold clears, cooldown elapses; finite shared evasion count; replacement starts a new observation window" };
  }
  const openingAlternatives = seconds => [0, Math.PI / 3, -Math.PI / 3, Math.PI / 2, -Math.PI / 2]
    .map(offset => ({ from: "bearing:incoming", ...(offset ? { offset } : {}), seconds }))
    .concat({ from: "nearestContact", seconds });
  // Flight for one alternative. context.bearing (radians toward received fire) overrides the latest
  // own received bearing; context.bodyPose(id) supplies the public body pose. Throws {bindingReason}.
  // Why the incoming-bearing input is absent, from own retained receipts only.
  function bearingInput(packet, context = {}) {
    if (Number.isFinite(context.bearing)) return { present: true, bearing: context.bearing, source: "trigger-bearing" };
    const groups = (packet.own?.incomingBeams?.groups || []).filter(g => Number.isFinite(g.bearing) && packet.time - g.lastAt >= 0)
      .sort((x, y) => y.lastAt - x.lastAt);
    const latest = groups[0];
    if (latest && packet.time - latest.lastAt <= ESCAPE_BEARING_FRESH_SECONDS)
      return { present: true, bearing: latest.bearing, ageSeconds: Math.round((packet.time - latest.lastAt) * 10) / 10,
        lastAt: latest.lastAt, receipts: latest.receipts, source: "own-light-receipt" };
    return { present: false, missing: latest ?
      `latest own directed-energy receipt is ${Math.round(packet.time - latest.lastAt)} s old (fresh limit ${ESCAPE_BEARING_FRESH_SECONDS} s)` :
      "no own directed-energy receipt with an arrival bearing in the last 60 s (shield/damage telemetry alone carries no direction)" };
  }
  function threatInput(packet) {
    const own = packet.own;
    const fresh = (packet.contacts || []).filter(c => !["friendly", "bearing"].includes(c.kind) &&
      (c.layer ?? 0) === (own.layer ?? 0) && [c.x, c.y, c.vx, c.vy, c.epoch].every(Number.isFinite) &&
      packet.time >= c.epoch && packet.time - c.epoch <= 30);
    return fresh.length ? { present: true, tracks: fresh.length } :
      { present: false, missing: "no fresh (≤30 s) same-layer enemy ranged track delivered to this hull" };
  }
  function escapeFlight(a, packet, context = {}) {
    const own = packet.own, wrap = x => Math.atan2(Math.sin(x), Math.cos(x));
    const unavailable = (reason, detail) => { throw Object.assign(new Error(reason), { bindingReason: reason, ...(detail ? { detail } : {}) }); };
    if (!own.inventory.some(m => m.hp > 0 && m.type === "drive")) unavailable("drive-unavailable");
    const burn = heading => ({ mode: "burn", heading: wrap(heading), power: context.power ?? 1, duration: a.seconds ?? 60 });
    if (a.flight) return copy(a.flight);
    if (a.heading !== undefined) return burn(a.heading);
    if (a.from === "bearing:incoming") {
      const input = bearingInput(packet, context);
      if (!input.present) unavailable("incoming-bearing-unavailable", input.missing);
      return burn(input.bearing + Math.PI + (a.offset ?? 0));
    }
    if (a.from === "nearestContact") {
      const near = (packet.contacts || []).filter(c => c.kind !== "friendly" && c.kind !== "bearing" &&
        (c.layer ?? 0) === (own.layer ?? 0) && [c.x, c.y, c.vx, c.vy].every(Number.isFinite) && packet.time - c.epoch >= 0 && packet.time - c.epoch <= 30)
        .map(c => ({ c, x: c.x + c.vx * (packet.time - c.epoch), y: c.y + c.vy * (packet.time - c.epoch) }))
        .sort((p, q) => Math.hypot(p.x - own.x, p.y - own.y) - Math.hypot(q.x - own.x, q.y - own.y) || String(p.c.id).localeCompare(String(q.c.id)))[0];
      const heading = near ? Math.atan2(own.y - near.y, own.x - near.x) : Number.isFinite(context.bearing) ? context.bearing + Math.PI : null;
      if (heading === null) unavailable("enemy-track-unavailable", `${threatInput(packet).missing ?? "no fresh enemy track"} and no trigger bearing`);
      return burn(heading + (a.offset ?? 0));
    }
    const id = (a.brake || a.to).slice(5);
    if ((own.layer ?? 0) !== 0 || !(packet.bodies || []).some(b => b.id === id)) unavailable("same-layer-public-body-unavailable");
    if (a.to) return { mode: "orbit", bodyId: id, altitude: a.altitude ?? 80 };
    const pose = context.bodyPose?.(id) ?? packet.bodies.find(b => b.id === id);
    if (!pose || ![pose.vx, pose.vy].every(Number.isFinite)) unavailable("body-pose-unavailable");
    const dvx = own.vx - pose.vx, dvy = own.vy - pose.vy;
    if (Math.hypot(dvx, dvy) < 1e-6) unavailable("already-matched-to-body");
    return burn(Math.atan2(-dvy, -dvx));
  }
  function escapeRank(flight, packet, forecast, standing, { closingThreat = false, beamOnly = false } = {}) {
    const own = packet.own, horizon = (flight.duration ?? 60) + 120;
    const points = forecast?.points?.filter(p => Number.isFinite(p.time) && p.time >= packet.time &&
      p.time <= packet.time + horizon && [p.x, p.y].every(Number.isFinite));
    if (forecast !== undefined && !(points?.length > 1))
      return { basis: "escape-forecast-unavailable", score: [0, 0, 0, 0, 0],
        admission: { policy: "delivered-escape-benefit-v1", status: "blocked",
          reason: "escape-forecast-unavailable", fallback: "retain-standing-flight" },
        reason: "An unavailable numerical candidate is not a kinematic forecast." };
    const samples = points?.length > 1 ? points : Array.from({ length: Math.ceil(horizon / 5) + 1 }, (_, i) => {
      const t = Math.min(horizon, i * 5), burn = Math.min(t, flight.duration ?? 60);
      const displacement = flight.mode === "burn" ? (own.acceleration || 0) * (flight.power ?? 1) * burn * (t - burn / 2) : 0;
      return { time: packet.time + t, x: own.x + own.vx * t + Math.cos(flight.heading || 0) * displacement,
        y: own.y + own.vy * t + Math.sin(flight.heading || 0) * displacement };
    });
    const contacts = (beamOnly ? [] : packet.contacts || []).filter(c => !["friendly", "bearing"].includes(c.kind) &&
      (c.layer ?? 0) === (own.layer ?? 0) &&
      [c.x, c.y, c.vx, c.vy, c.epoch].every(Number.isFinite) && packet.time >= c.epoch &&
      packet.time - (c.measurementEpoch ?? c.epoch) >= 0 && packet.time - (c.measurementEpoch ?? c.epoch) <= 30);
    const at = time => {
      if (standing === undefined) return { x: own.x + own.vx * (time - packet.time), y: own.y + own.vy * (time - packet.time) };
      const points = standing?.points;
      if (!points?.length || time < points[0].time - 1e-8 || time > points.at(-1).time + 1e-8) return null;
      const i = points.findIndex(p => p.time >= time);
      if (i <= 0) return points[0];
      const a = points[i - 1], b = points[i], q = (time - a.time) / (b.time - a.time);
      return { x: a.x + q * (b.x - a.x), y: a.y + q * (b.y - a.y) };
    };
    const baseline = samples.map(p => ({ ...at(p.time), time: p.time }));
    const complete = baseline.every(p => [p.x, p.y].every(Number.isFinite));
    const admission = { policy: "delivered-escape-benefit-v1", status: "blocked", fallback: "retain-standing-flight",
      margins: { netSeparationKm: 25, minimumRangeImprovementKm: 25, earlierRangeExitSeconds: 5, maxExtraClosingForExitKm: 5 },
      horizonSeconds: samples.at(-1).time - packet.time,
      baseline: standing === undefined ? "own constant velocity (no integrated baseline supplied)" : "retained flight and progress, shared own/public forecast",
      meaning: "Conditional delivered-threat geometry only; future manoeuvres, fire eligibility and survival unknown." };
    if (contacts.length) {
      const uncertaintyKnown = contacts.every(c => [c.positionSigma, c.velocitySigma].every(Number.isFinite));
      admission.uncertainty = uncertaintyKnown ? "delivered position/velocity sigma; same-age lower-range comparison" :
        "Some uncertainty is unknown; point-estimate comparison only, no range-exit admission.";
      let gain = Infinity, exit = 0, closing = 0, improvement = Infinity, extraClosing = 0, earlierExit = Infinity;
      let closestGain = Infinity, closeHazards = 0, minimumRangeImprovement = Infinity;
      for (const c of contacts) {
        const range = p => {
          const age = p.time - c.epoch;
          return Math.hypot(p.x - c.x - c.vx * age, p.y - c.y - c.vy * age) -
            Math.max(0, c.positionSigma || 0) - Math.max(0, c.velocitySigma || 0) * age;
        };
        const closestRange = path => {
          let closest = range(path[0]);
          for (let i = 1; i < path.length; i++) {
            const a = path[i - 1], b = path[i], dt = b.time - a.time;
            const x = a.x - c.x - c.vx * (a.time - c.epoch), y = a.y - c.y - c.vy * (a.time - c.epoch);
            const dx = b.x - a.x - c.vx * dt, dy = b.y - a.y - c.vy * dt, dd = dx * dx + dy * dy;
            const q = dd > 0 ? Math.max(0, Math.min(1, -(x * dx + y * dy) / dd)) : 0;
            // End-of-segment sigma bounds its interior; don't alias a fast flyby between samples.
            closest = Math.min(closest, Math.hypot(x + q * dx, y + q * dy) -
              Math.max(0, c.positionSigma || 0) - Math.max(0, c.velocitySigma || 0) * (b.time - c.epoch));
          }
          return closest;
        };
        const initial = range({ ...own, time: packet.time }), final = range(samples.at(-1));
        gain = Math.min(gain, final - initial);
        closing = Math.max(closing, ...samples.map(p => initial - range(p)));
        const lastInside = samples.findLastIndex(p => range(p) <= 2000);
        const candidateExit = lastInside === samples.length - 1 ? Infinity : lastInside < 0 ? 0 :
          samples[lastInside + 1].time - packet.time;
        exit = Math.max(exit, candidateExit);
        if (complete) {
          improvement = Math.min(improvement, final - range(baseline.at(-1)));
          const before = closestRange(baseline), after = closestRange(samples);
          extraClosing = Math.max(extraClosing, before - after);
          minimumRangeImprovement = Math.min(minimumRangeImprovement, after - before);
          if (closingThreat && before <= 13 + (own.radius || 1) &&
              [c.positionSigma, c.velocitySigma].every(Number.isFinite)) {
            closeHazards++;
            closestGain = Math.min(closestGain, after - before);
          }
          const last = baseline.findLastIndex(p => range(p) <= 2000);
          const baselineExit = last === baseline.length - 1 ? Infinity : last < 0 ? 0 : baseline[last + 1].time - packet.time;
          earlierExit = Math.min(earlierExit, Number.isFinite(candidateExit) ?
            (Number.isFinite(baselineExit) ? baselineExit : horizon) - candidateExit : 0);
        }
      }
      Object.assign(admission, { reason: !complete ? "standing-forecast-unavailable" :
        improvement - extraClosing >= 25 && extraClosing <= 5 || minimumRangeImprovement >= 25 && extraClosing <= 5 ||
          uncertaintyKnown && earlierExit >= 5 && extraClosing <= 5 ||
          closeHazards > 0 && closestGain >= 2 && extraClosing <= 5 ?
          "measured-threat-relief" : "minimum-escape-benefit-not-met",
        separationImprovementKm: complete ? improvement : null, extraClosingKm: complete ? extraClosing : null,
        netSeparationImprovementKm: complete ? improvement - extraClosing : null,
        minimumRangeImprovementKm: complete ? minimumRangeImprovement : null,
        earlierRangeExitSeconds: complete ? earlierExit : null });
      if (closingThreat) Object.assign(admission, { closeHazardsAssessed: closeHazards,
        closestApproachImprovementKm: closeHazards ? closestGain : null,
        margins: { ...admission.margins, closingHazardMissImprovementKm: 2 } });
      if (admission.reason === "measured-threat-relief") admission.status = "admitted";
      // A path through or past the threat is not an escape even if it ends farther away.
      const keeps = gain >= 0 && closing <= ESCAPE_CLOSING_TOLERANCE_KM;
      return { basis: "delivered-enemy-CV-and-uncertainty", exitSeconds: Number.isFinite(exit) ? exit : null,
        rangeGainKm: gain, closingKm: closing, admission, score: [admission.status === "admitted" ? 1 : 0, keeps ? 1 : 0, Number.isFinite(exit) ? 1 : 0, Number.isFinite(exit) ? -exit : 0, gain - closing],
        reason: `Sampled clearance of nominal 2000 km reach: ${Number.isFinite(exit) ? `by ${exit}s` : "not within horizon"}; worst delivered-threat range gain ${Math.round(gain)} km${closing > ESCAPE_CLOSING_TOLERANCE_KM ? `, closing ${Math.round(closing)} km on the way` : ""}. CV estimates, not guaranteed fire eligibility.` };
    }
    const beams = (own.incomingBeams?.groups || []).filter(g => Number.isFinite(g.bearing) &&
      packet.time >= g.lastAt && packet.time - g.lastAt <= 60);
    if (beams.length) {
      const end = samples.at(-1), gain = Math.min(...beams.map(g =>
        -(end.x - own.x) * Math.cos(g.bearing) - (end.y - own.y) * Math.sin(g.bearing)));
      const duringBurn = samples.map((p, i) => ({ p, b: baseline[i] }))
        .filter(({ p }) => p.time <= packet.time + (flight.duration ?? 60) + 1e-8);
      const burnComplete = duringBurn.every(({ b }) => [b.x, b.y].every(Number.isFinite));
      const improvement = burnComplete ? Math.min(...beams.map(g => Math.max(...duringBurn.map(({ p, b }) => {
        const x = p.x - b.x, y = p.y - b.y;
        return Math.max(-x * Math.cos(g.bearing) - y * Math.sin(g.bearing),
          Math.abs(-x * Math.sin(g.bearing) + y * Math.cos(g.bearing)));
      })))) : null;
      Object.assign(admission, { status: improvement >= .25 ? "admitted" : "blocked",
        reason: !burnComplete ? "standing-forecast-unavailable" : improvement >= .25 ? "delivered-beam-ray-displacement" : "minimum-escape-benefit-not-met",
        margins: { beamRayDisplacementKm: .25 },
        beamRayDisplacementKm: improvement, measuredDuringBurnSeconds: flight.duration ?? 60,
        scope: `${beamOnly ? "Objective-preserving terminal jink. " : ""}Away from or transverse to received beam rays during the burn; range relief remains unknown.` });
      return { basis: "received-beam-bearing-only", rangeGainKm: null, awayDisplacementKm: gain, admission, score: [admission.status === "admitted" ? 1 : 0, 0, gain >= 0 ? 1 : 0, 0, gain],
        reason: `Worst received-bearing away displacement ${Math.round(gain)} km; range and time outside weapon reach unknown.` };
    }
    return { basis: "no-delivered-threat-geometry", admission: { ...admission, reason: "no-fresh-delivered-threat-geometry" },
      score: [0, 0, 0, 0, 0], reason: "No fresh delivered threat geometry; standing objective route retained." };
  }
  const label = a => a.derived ? `derived away-from-delivered-threat${a.offset ? `${a.offset > 0 ? "+" : ""}${Math.round(a.offset * 180 / Math.PI)}°` : ""}` :
    a.from ? `${a.from}${a.offset ? `${a.offset > 0 ? "+" : ""}${Math.round(a.offset * 180 / Math.PI)}°` : ""}` :
    a.heading !== undefined ? `heading ${Math.round(a.heading * 1000) / 1000}` : a.brake ? `brake ${a.brake}` : a.to ? `to ${a.to}` : a.flight ? `flight ${a.flight.mode}` : "alternative";
  // Clearance and ranking do not establish benefit. Compare the retained trajectory first;
  // derived headings keep the authored burn limits. allPoor describes the absolute reach
  // comparison, independently of admission's measured improvement over the retained route.
  function resolveEscape(escape, packet, clear, context = {}) {
    const blocked = [], cleared = [], considered = [];
    const attempt = (a, index) => {
      try {
        const flight = escapeFlight(a, packet, a.derived ? { ...context, power: a.power } : context);
        const forecast = clear(flight);
        const ranking = escapeRank(flight, packet, forecast, clear.standing?.((flight.duration ?? 60) + 120));
        cleared.push({ flight, index, ranking, derived: !!a.derived });
        considered.push({ index, alternative: label(a), status: "cleared", ...rankingSummary(ranking) });
      } catch (error) {
        if (!error.bindingReason) throw error;
        if (!a.derived) blocked.push({ index, reason: error.bindingReason, ...(error.detail ? { detail: error.detail } : {}) });
        considered.push({ index, alternative: label(a), status: "blocked", reason: error.bindingReason, ...(error.detail ? { detail: error.detail } : {}) });
      }
    };
    escape.alternatives.forEach(attempt);
    const order = (a, b) => {
      for (let i = 0; i < a.ranking.score.length; i++) {
        const delta = b.ranking.score[i] - a.ranking.score[i];
        if (delta) return delta;
      }
      return Number(a.derived) - Number(b.derived) || a.index - b.index;
    };
    cleared.sort(order);
    const poor = c => c.ranking.basis === "delivered-enemy-CV-and-uncertainty" ? c.ranking.rangeGainKm < 0 || c.ranking.closingKm > ESCAPE_CLOSING_TOLERANCE_KM || c.ranking.exitSeconds === null :
      c.ranking.basis === "received-beam-bearing-only" ? c.ranking.awayDisplacementKm < 0 : false;
    let derived = false;
    if (!escape.authoredOnly && !context.lateralOnly && escape.alternatives.some(a => !a.to) &&
      (cleared.length ? poor(cleared[0]) && cleared[0].ranking.basis === "delivered-enemy-CV-and-uncertainty" :
        threatInput(packet).present)) {
      const authored = escape.alternatives.filter(a => !a.to).map(a => a.flight?.duration ?? a.seconds ?? 60);
      const seconds = authored.length ? Math.max(...authored) : 60;
      const power = Math.max(...escape.alternatives.filter(a => !a.to).map(a => a.flight?.power ?? context.power ?? 1));
      [0, Math.PI / 4, -Math.PI / 4].forEach((offset, k) =>
        attempt({ from: "nearestContact", offset, seconds, power, derived: true }, escape.alternatives.length + k));
      cleared.sort(order); derived = true;
    }
    const inputs = { incomingBearing: bearingInput(packet, context), deliveredThreats: threatInput(packet) };
    for (const value of Object.values(inputs)) if (Number.isFinite(value.bearing)) value.bearing = Math.round(value.bearing * 1000) / 1000;
    const chosen = cleared[0];
    if (!chosen) return { flight: null, index: null, blocked, considered, inputs, ...(derived ? { derivedConsidered: true } : {}) };
    if (!context.rankOnly && chosen.ranking.admission.status !== "admitted") return { flight: null, index: null,
      blocked: [...blocked, { index: chosen.index, reason: chosen.ranking.admission.reason, detail: chosen.ranking.admission }],
      considered, inputs, ranking: chosen.ranking, allPoor: true, ...(derived ? { derivedConsidered: true } : {}) };
    for (const row of considered) if (row.index === chosen.index) row.status = "selected";
    const { score, ...ranking } = chosen.ranking;
    return { flight: chosen.flight, index: chosen.index, blocked, ranking, considered, inputs,
      ...(context.rankedHeadings ? { headings: cleared.map(c => c.flight.heading) } : {}),
      timing: { authoredBurnSeconds: escape.alternatives.filter(a => !a.to).map(a => a.seconds ?? 60),
        selectedBurnSeconds: chosen.flight.duration ?? null,
        burnEndsAt: Number.isFinite(chosen.flight.duration) ? packet.time + chosen.flight.duration : null },
      ...(chosen.derived ? { derived: true } : {}), ...(derived ? { derivedConsidered: true } : {}),
      ...(poor(chosen) ? { allPoor: true } : {}) };
  }
  function rankingSummary(r) {
    return { admission: r.admission, ...(Number.isFinite(r.rangeGainKm) ? { rangeGainKm: Math.round(r.rangeGainKm) } : {}),
      ...(r.closingKm > ESCAPE_CLOSING_TOLERANCE_KM ? { closingKm: Math.round(r.closingKm) } : {}),
      ...(r.exitSeconds !== undefined ? { exitSeconds: Number.isFinite(r.exitSeconds) ? Math.round(r.exitSeconds) : null } : {}),
      ...(Number.isFinite(r.awayDisplacementKm) ? { awayDisplacementKm: Math.round(r.awayDisplacementKm) } : {}), basis: r.basis };
  }
  function coverOrders(response, packet, state, drain, bankTrend) {
    const c = response.cover, own = packet.own, time = packet.time;
    delete state.resumeDue;
    const received = (own.incomingBeams?.groups || []).filter(g => Number.isFinite(g.bearing) &&
      time >= g.lastAt).sort((a, b) => b.lastAt - a.lastAt)[0];
    if (received && received.lastAt >= (state.lastBeamAt ?? -Infinity)) {
      state.lastBeamAt = received.lastAt; state.bearing = received.bearing;
    }
    const beam = time < state.lastBeamAt + c.clearSeconds - 1e-8 ? { bearing: state.bearing } : null;
    const gate = (reason, met = false, inputs = {}) => state.gate = { at: time, reason, met,
      lastBeamAt: Number.isFinite(state.lastBeamAt) ? state.lastBeamAt : null, clearSeconds: c.clearSeconds, ...inputs };
    if (!beam) {
      gate(state.phase === "withdraw" ? "awaiting-withdrawal-return" : "no-fresh-received-fire");
      if (state.phase !== "withdraw") { state.phase = "idle"; return null; }
      if (c.resume && !c.return) state.resumeDue = true;
      state.phase = "idle";
      return null;
    }
    const shields = own.inventory.filter(m => m.hp > 0 && m.type === "shield");
    if (!shields.length) {
      gate("no-live-shield");
      return null;
    }
    const orders = { ...copy(response.orders), moduleMissions: { ...copy(response.orders.moduleMissions || {}),
      ...Object.fromEntries(shields.map(m => [m.id,
        { enabled: true, strategy: "steady", ...copy(response.orders.systems?.shield || {}),
          ...copy(response.orders.moduleMissions?.[m.id] || {}), mode: "fixed", heading: beam.bearing }])) } };
    if (!own.inventory.some(m => m.hp > 0 && m.type === "drive")) {
      state.phase = "cover";
      gate("no-live-drive;in-place-shield-fallback", true);
      return orders;
    }
    const rules = packet.public?.rules;
    const reserveBasis = ["weakest", "lowest", "facing"].includes(c.shieldBasis) ? c.shieldBasis : "aggregate";
    const selected = bankTrend && reserveBasis !== "aggregate" ? [] : null;
    const { fraction: reserve = null, basis } = shieldReserve(own, rules, reserveBasis, selected) || {};
    const sample = bankTrend?.current?.time === time ? bankTrend.previous : bankTrend?.current;
    const dt = time - sample?.time;
    const prior = selected?.length && dt >= 1 - 1e-8 ? previousShieldFraction(selected, rules, sample.fractions) : null;
    const rate = basis === "aggregate" || basis === "aggregate-no-bearing" ? drain?.drainPerSecond :
      prior !== null ? (prior - reserve) / dt : null;
    const seconds = rate > 0 ? (reserve - c.reserveFraction) / rate : null;
    const withdraw = reserve !== null && (reserve <= c.reserveFraction || seconds !== null && seconds <= c.reserveSeconds) &&
      !(state.escapeRetryAt > time);
    gate(state.escapeRetryAt > time ? "escape-retry" : withdraw ? "reserve-withdrawal-ready" :
      state.phase === "withdraw" ? "withdrawal-active" : "reserve-above-withdrawal-margin", withdraw,
      { reserve, reserveFraction: c.reserveFraction, secondsToReserve: seconds, reserveSeconds: c.reserveSeconds,
        ...(state.escapeRetryAt > time ? { retryAt: state.escapeRetryAt } : {}) });
    if (state.phase !== "withdraw" && withdraw) {
      state.phase = "withdraw";
      orders.flight = { ...copy(c.withdrawal), ...(c.withdrawal.mode === "burn" ?
        { heading: Math.atan2(Math.sin(beam.bearing + Math.PI), Math.cos(beam.bearing + Math.PI)) } : {}) };
      state.withdrawBearing = beam.bearing;
    } else if (state.phase !== "withdraw") state.phase = "cover";
    if (!orders.flight && state.heading === beam.bearing && state.phase === state.appliedPhase) return null;
    state.heading = beam.bearing; state.appliedPhase = state.phase;
    return orders;
  }
  // Own live shield charge / capacity from own module telemetry; null when unknown or shieldless.
  function shieldFraction(own, rules) {
    const shields = (own?.inventory || []).filter(m => m.hp > 0 && m.type === "shield"), per = rules?.shieldCapacity;
    const capacity = shields.reduce((n, m) => n + (m.shieldCapacity ?? per ?? NaN), 0);
    const charge = shields.reduce((n, m) => n + (m.shieldCharge ?? NaN), 0);
    return capacity > 0 && Number.isFinite(charge) ? charge / capacity : null;
  }
  function sampleShieldBanks(own, rules, time, trend) {
    const previous = trend?.current;
    if (previous && time - previous.time < 1 - 1e-8) return trend;
    const fractions = {};
    for (const m of own.inventory) if (m.type === "shield" && m.hp > 0) {
      const fraction = m.shieldCharge / (m.shieldCapacity ?? rules?.shieldCapacity);
      if (Number.isFinite(fraction)) fractions[m.id] = fraction;
    }
    return { current: { time, fractions }, previous };
  }
  function previousShieldFraction(selected, rules, fractions) {
    // Reuse the current selection so slew or a new weakest bank is not mistaken for drain.
    let charge = 0, capacity = 0;
    for (const m of selected) {
      const prior = fractions[m.id], max = m.shieldCapacity ?? rules?.shieldCapacity;
      if (!Number.isFinite(prior)) return null;
      charge += prior * max;
      capacity += max;
    }
    return capacity > 0 ? charge / capacity : null;
  }
  // Weakest relevant shield from own telemetry: enabled modules whose fixed or all-round arc contains
  // the latest own received-beam bearing; with no such bearing or no determinably facing module, the
  // weakest operational shield. Basis "aggregate" is the summed bank (shieldFraction).
  function shieldReserve(own, rules, basis = "aggregate", selected) {
    if (!["weakest", "lowest", "facing", "any-facing"].includes(basis)) {
      const fraction = shieldFraction(own, rules);
      return fraction === null ? null : { fraction, basis: "aggregate" };
    }
    const per = rules?.shieldCapacity, wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
    const shields = (own?.inventory || []).filter(m => m.hp > 0 && m.type === "shield")
      .map(m => ({ m, fraction: (m.shieldCharge ?? NaN) / (m.shieldCapacity ?? per ?? NaN) }));
    if (!shields.length || shields.some(s => !Number.isFinite(s.fraction))) return null;
    // Lowest: the most depleted live bank regardless of facing, so collapse of one bank fires before penetration.
    if (basis === "lowest") {
      const low = shields.reduce((a, b) => b.fraction < a.fraction ? b : a);
      selected?.push(low.m);
      return { fraction: low.fraction, basis: "lowest", moduleId: low.m.id };
    }
    const beam = (own.incomingBeams?.groups || []).filter(g => Number.isFinite(g.bearing))
      .sort((a, b) => b.lastAt - a.lastAt)[0];
    const facing = beam ? shields.filter(({ m }) => {
      const s = { ...own.systems?.shield, ...m.mission };
      if (s.enabled === false) return false;
      if (s.width >= 2 * Math.PI - 1e-6) return true;
      return s.mode === "fixed" && Number.isFinite(s.heading) && Number.isFinite(s.width) &&
        Math.abs(wrap(beam.bearing - s.heading)) <= s.width / 2 + 1e-9;
    }) : [];
    if (basis === "any-facing") {
      if (!beam) {
        const fraction = shieldFraction(own, rules);
        return fraction === null ? null : { fraction, basis: "aggregate-no-bearing" };
      }
      const low = facing.reduce((a, b) => !a || b.fraction < a.fraction ? b : a, null);
      return { fraction: low?.fraction ?? 0, basis, bearing: beam.bearing, modules: facing.length,
        ...(low ? { moduleId: low.m.id } : {}) };
    }
    // Facing: combined charge of every enabled bank whose arc covers the latest own received bearing, so a
    // staggered bank set reads its actual coverage; no covering bank is zero coverage. Without a delivered
    // bearing it is the aggregate reserve, labelled as such.
    if (basis === "facing") {
      if (!beam) { const fraction = shieldFraction(own, rules); return fraction === null ? null : { fraction, basis: "aggregate-no-bearing" }; }
      if (selected) for (const { m } of facing) selected.push(m);
      const capacity = facing.reduce((n, { m }) => n + (m.shieldCapacity ?? per), 0);
      return { fraction: capacity > 0 ? facing.reduce((n, { m }) => n + m.shieldCharge, 0) / capacity : 0, basis: "facing-banks",
        bearing: beam.bearing, modules: facing.length, ...(facing.length ? {} : { uncovered: true }) };
    }
    const weakest = (facing.length ? facing : shields).reduce((a, b) => b.fraction < a.fraction ? b : a);
    selected?.push(weakest.m);
    return { fraction: weakest.fraction, basis: facing.length ? "facing" : "weakest", moduleId: weakest.m.id,
      ...(facing.length ? { bearing: beam.bearing } : {}) };
  }
  // Usable protective coverage from own hardware settings only: the charge of live banks that are enabled,
  // raised by their own schedule and whose fixed or all-round arc covers the bearing, over the hull's installed
  // live shield capacity. It is piecewise constant between own schedule edges, so it is evaluated exactly on
  // [at, at + lookahead]. Laser-linked sync-open banks count as open whenever a linked own laser is enabled and
  // on its schedule (worst case: an own pulse coincides with incoming light). Track-mode banks have no
  // determinable arc here and do not count. Without a bearing, the worst of eight sampled bearings is used.
  function protectiveCoverage(own, rules, { at = 0, bearing = null, lookahead = null } = {}) {
    const per = rules?.shieldCapacity, wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), TAU = 2 * Math.PI;
    const shields = (own?.inventory || []).filter(m => m.hp > 0 && m.type === "shield");
    const capacity = shields.reduce((n, m) => n + (m.shieldCapacity ?? per ?? NaN), 0);
    if (!shields.length || !(capacity > 0) || shields.some(m => !Number.isFinite(m.shieldCharge))) return null;
    const on = (schedule, t) => {
      if (!schedule || !Number.isFinite(schedule.period) || schedule.period <= 0) return true;
      let phase = ((t - (schedule.phase || 0)) % schedule.period + schedule.period) % schedule.period;
      if (schedule.period - phase < 1e-9) phase = 0;
      return schedule.duty >= 1 || schedule.duty > 0 && phase < schedule.period * schedule.duty - 1e-9;
    };
    const lasers = (own.inventory || []).filter(m => m.hp > 0 && m.type === "laser")
      .map(m => ({ ...own.systems?.laser, ...m.mission })).filter(s => s.enabled !== false);
    const synced = s => {
      const type = s.syncSystem || "laser";
      if (type === "laser") return { schedules: lasers.map(l => l.schedule || null), any: lasers.length > 0 };
      const g = own.systems?.[type] || {}, active = type === "sensor" ? g.mode !== "off" && g.active !== false : g.effect !== "none";
      return { schedules: active ? [g.schedule || null] : [], any: active };
    };
    const banks = shields.map(m => {
      const s = { ...own.systems?.shield, ...m.mission };
      const allRound = s.width >= TAU - 1e-6, fixed = s.mode === "fixed" && Number.isFinite(s.heading) && Number.isFinite(s.width);
      const link = String(s.strategy || "").startsWith("sync-") ? synced(s) : null;
      return { m, s, allRound, fixed, link, capacity: m.shieldCapacity ?? per,
        state: s.enabled === false ? "disabled" : s.strategy === "cycle" ? "cycle" : link ? (s.strategy === "sync-open" && (s.syncSystem || "laser") === "laser" ? "pulse-gated" : "synced") :
          !allRound && !fixed ? "track" : "steady" };
    });
    const raisedAt = (b, t) => {
      if (b.state === "disabled") return false;
      if (b.state === "cycle") return on(b.s.schedule, t);
      if (b.link) {
        const active = b.link.any && b.link.schedules.some(x => on(x, t));
        return b.s.strategy === "sync-open" ? !active : active;
      }
      return true;
    };
    const covers = (b, x) => b.allRound || b.fixed && Math.abs(wrap(x - b.s.heading)) <= b.s.width / 2 + 1e-9;
    const schedules = banks.flatMap(b => b.state === "cycle" ? [b.s.schedule] : b.link ? b.link.schedules : []).filter(x => x && Number.isFinite(x.period));
    const span = Number.isFinite(lookahead) ? lookahead : Math.min(10, Math.max(2, ...schedules.map(x => x.period)));
    const edges = new Set([at]);
    for (const x of schedules) for (const offset of [0, x.period * Math.min(1, Math.max(0, x.duty))]) {
      let k = Math.ceil((at - (x.phase || 0) - offset) / x.period - 1e-9);
      for (let e = (x.phase || 0) + offset + k * x.period; e < at + span - 1e-9; e = (x.phase || 0) + offset + ++k * x.period) if (e > at + 1e-9) edges.add(e);
    }
    const times = [...edges].sort((a, b) => a - b);
    const bearings = Number.isFinite(bearing) ? [bearing] : Array.from({ length: 8 }, (_, k) => -Math.PI + k * Math.PI / 4);
    let worst = null;
    for (const x of bearings) {
      let min = Infinity, minAt = at, weighted = 0, open = 0;
      times.forEach((t, i) => {
        const length = (times[i + 1] ?? at + span) - t;
        const usable = banks.reduce((n, b) => n + (covers(b, x) && raisedAt(b, t + 1e-6) ? Math.max(0, b.m.shieldCharge) : 0), 0) / capacity;
        if (usable < min - 1e-12) { min = usable; minAt = t; }
        weighted += usable * length; if (usable <= 1e-9) open += length;
      });
      const row = { worst: min, worstAt: minAt, mean: weighted / span, openFraction: open / span, bearing: x };
      if (!worst || row.worst < worst.worst - 1e-12) worst = row;
    }
    const covering = banks.filter(b => covers(b, worst.bearing));
    return { fraction: worst.worst, mean: worst.mean, openFraction: worst.openFraction, worstAt: worst.worstAt, lookahead: span,
      bearing: worst.bearing, bearingBasis: Number.isFinite(bearing) ? "latest-received" : "unknown-worst-of-8",
      banks: banks.length, covering: covering.length, pulseGated: covering.filter(b => b.state === "pulse-gated").length,
      trackBanks: banks.filter(b => b.state === "track").length };
  }
  function watchRangeDistance(contact, age, point, rangeKm) {
    const uncertainty = Math.max(0, contact.positionSigma || 0) + Math.max(0, contact.velocitySigma || 0) * age;
    // Uncertainty can cushion the range boundary, not turn a distant smear into a local threat.
    return Math.hypot(contact.x + contact.vx * age - point.x, contact.y + contact.vy * age - point.y) -
      Math.min(uncertainty, rangeKm * .2);
  }
  // Only receiver-local packets enter this evaluator. Dwell state stays in captainReview.
  function evaluate(program, packet, state = {}) {
    const own = packet.own, live = own.inventory.filter(m => m.hp > 0), time = packet.time;
    const alerts = packet.alerts || [], since = state.since ||= {}, active = [], nextActive = {};
    for (const w of program.watch?.wakeWhen || []) {
      const c = w.condition;
      let met = false;
      if (c.type === "hp-loss") met = packet.hpLoss >= (c.amount ?? c.fraction * own.inventory.reduce((n, m) => n + (m.maxHp ?? m.hp), 0));
      if (c.type === "shield-below") {
        const fraction = shieldReserve(own, packet.public?.rules, c.basis)?.fraction ?? null;
        met = fraction !== null && fraction < c.fraction;
      }
      if (c.type === "capability-lost") met = alerts.some(a => a.active && a.event === "capability-lost" &&
        a.detail?.moduleType === (c.capability === "weapon" ? "laser" : c.capability));
      if (c.type === "flight-failed") met = own.flightProgress?.status === "failed";
      if (c.type === "cargo-picked-up" || c.type === "cargo-lost") met = alerts.some(a => a.active && a.event === "cargo" &&
        (c.type === "cargo-picked-up" ? a.detail?.count > a.detail?.previousCount : a.detail?.count < a.detail?.previousCount));
      if (c.type === "incoming-beams") met = own.incomingBeams?.groups?.some(g => g.lastAt > (state.lastBeamAt ?? -Infinity));
      if (c.type === "contact-band") met = contactBandMatches(c, packet.contacts, own, time).length > 0;
      if (c.type === "contact-within" || c.type === "contact-at-site") {
        const point = c.type === "contact-within" ? own : packet.bodies.find(b => b.id === c.bodyId);
        met = !!point && packet.contacts.some(contact => {
          const age = time - contact.epoch;
          if (["friendly", "bearing"].includes(contact.kind) || contact.layer !== (c.type === "contact-within" ? own.layer : 0) ||
              ![contact.x, contact.y, contact.vx, contact.vy, age].every(Number.isFinite) || age < 0 || age > (c.maxAgeSeconds ?? 30)) return false;
          return watchRangeDistance(contact, age, point, c.rangeKm) <= c.rangeKm;
        });
        if (met) since[w.id] ??= time; else delete since[w.id];
        if (c.type === "contact-at-site") met &&= time - since[w.id] >= c.seconds;
      }
      if (met) {
        const band = c.type === "hp-loss" ? Math.floor(packet.hpLoss /
          (c.amount ?? c.fraction * own.inventory.reduce((n, m) => n + (m.maxHp ?? m.hp), 0))) : 1;
        nextActive[w.id] = band;
        if (!state.active?.[w.id] || band > state.active[w.id] || ["incoming-beams", "cargo-picked-up", "cargo-lost"].includes(c.type))
          active.push(copy(w));
      }
    }
    const beamAt = Math.max(-Infinity, ...(own.incomingBeams?.groups || []).map(g => g.lastAt));
    if (Number.isFinite(beamAt)) state.lastBeamAt = beamAt;
    state.active = nextActive;
    return active;
  }
  // One own-state clock projection for runtime traces, previews and commander/captain inspection.
  // Deadlines are gates, not promises of an actuation epoch; unknown starts/progress stay unknown.
  function clocks(own, at, program = own.captain?.program, review = own.captainReview || {}, rules = {}, responseId) {
    const finite = Number.isFinite, n = v => finite(v) ? +v.toFixed(3) : null;
    const elapsed = start => finite(start) ? n(Math.max(0, at - start)) : null;
    const flight = own.flight || {}, progress = own.flightProgress || {};
    const index = flight.mode === "sequence" ? progress.index ?? 0 : null;
    const leg = index === null ? flight : flight.legs?.[index] || {};
    const start = index === null ? flight.startedAt : progress.startedAt ?? flight.startedAt;
    const span = leg.duration ?? leg.timeout ?? (["strike", "intercept"].includes(leg.mode) ? leg.horizon : undefined);
    const deadline = finite(start) && finite(span) ? start + span : null;
    const goal = progress.goal || {};
    const flightClock = { mode: leg.mode ?? "coast", legIndex: index, startedAt: n(start), elapsedSeconds: elapsed(start),
      status: progress.status ?? null, kind: finite(leg.duration) ? "scheduled" : leg.mode === "coast" ? "continuous" : "goal-gated",
      deadlineAt: n(deadline), remainingSeconds: deadline === null ? null : n(Math.max(0, deadline - at)),
      ...(goal.condition ? { goal: { condition: goal.condition, reached: goal.reached ?? null,
        ...Object.fromEntries(["since", "startedAt", "dwell", "coupling", "requiredDwell", "completedAt"]
          .filter(k => finite(goal[k])).map(k => [k, n(goal[k])])) } } : {}) };
    const capture = (x, moduleId = null) => {
      if (!x) return null;
      const remaining = (done, required) => finite(done) && finite(required) ? n(Math.max(0, required - done)) : null;
      const excavation = n(x.excavation), coupling = n(x.coupling);
      const requiredExcavation = n(x.requiredExcavation ?? rules.excavationDwell);
      const requiredCoupling = n(x.requiredCoupling ?? rules.captureDwell);
      const excavationLeft = remaining(excavation, requiredExcavation), couplingLeft = remaining(coupling, requiredCoupling);
      const progressing = !!x.active && !x.complete && !x.blockedByOpposing;
      return { moduleId, bodyId: x.bodyId ?? null, active: !!x.active, complete: !!x.complete,
        contested: !!x.blockedByOpposing, lastAt: n(x.lastAt), excavation, requiredExcavation,
        coupling, requiredCoupling, excavationLeft, couplingLeft,
        earliestCompletionAt: progressing && excavationLeft !== null && couplingLeft !== null ? n(at + excavationLeft + couplingLeft) : null,
        basis: "Own work, if continuously eligible and uncontested; broken coupling restarts." };
    };
    const captures = [capture(own.extraction), ...(own.inventory || []).filter(m => m.captureState?.extraction)
      .map(m => capture(m.captureState.extraction, m.id))].filter(Boolean);
    const published = own.captain?.responseState?.[0]?.monitor?.reactions;
    const ledger = own.flightLayers && MissionLedgerMod;
    const evasion = ledger ? ledger.flightResponse(own, "evasion") : published?.evasion;
    const evasionId = ledger ? evasion?.ownerId : evasion?.responseId;
    const history = review.evasionHistory || published?.evasion;
    const resumes = evasion && (ledger ? ledger.flightUnder(own, evasion) : evasion.restores);
    const beamAt = Math.max(-Infinity, ...(own.incomingBeams?.groups || []).filter(g => g.lastAt <= at).map(g => g.lastAt));
    const responses = (program?.responses || []).filter(r => !responseId || r.id === responseId).slice(0, 16).map(r => {
      const last = review.responses?.[r.id] || {}, dynamic = r[reflexEngine().kind(r)];
      const expiry = MissionLedgerMod ? MissionLedgerMod.responseExpiry(own, r.id) : undefined;
      const publishedState = own.captain?.responseState?.find(row => row.id === r.id)?.runtime;
      const cueEndsAt = expiry?.kind === "cue" ? expiry.at : publishedState?.cueEndsAt;
      const restoring = expiry?.kind === "response-recovery" || publishedState?.revertPending;
      const evading = evasionId === r.id && evasion;
      const saved = ledger ? ledger.flightResponse(own, "withdrawal", r.id) :
        published?.escapeReturn?.responseId === r.id ? published.escapeReturn : null;
      const firedAt = evading ? evasion.startedAt : r.evasion ? history?.startedAt : last.at;
      const cooldown = r.evasion?.cooldown ?? dynamic?.cooldown ?? r.rearm?.cooldownSeconds;
      const cooldownAt = finite(firedAt) && finite(cooldown) ? firedAt + cooldown : null;
      const quietStart = r.revert && Math.max(expiry?.startedAt ?? last.at ?? publishedState?.at ?? -Infinity,
        r.revert.quiet === "damage" ? review.lastDamageAt ?? -Infinity : beamAt);
      const returnSpec = saved?.spec || saved?.gates;
      const returnQuietStart = returnSpec ? Math.max(saved.startedAt ?? saved.departedAt ?? -Infinity, beamAt, saved.lastThreatAt ?? -Infinity) : null;
      return { responseId: r.id, firedAt: n(last.at), evaluatedAt: n(review.time),
        cooldownEndsAt: n(cooldownAt), cooldownLeft: cooldownAt === null ? null : n(Math.max(0, cooldownAt - at)),
        ...(evading ? { burnEndsAt: n(evasion.expiry?.at ?? evasion.endsAt), savedFlightStartedAt: n(resumes?.flight?.startedAt),
          savedLegStartedAt: n(resumes?.progress?.startedAt) } : {}),
        ...(cueEndsAt !== undefined ? { cueEndsAt: n(cueEndsAt) } : {}),
        ...(restoring && r.revert ? { restoreQuietSince: n(quietStart),
          restoreNotBefore: n(quietStart + r.revert.afterSeconds),
          shieldGate: r.revert.shieldAtLeast ?? null, shieldBasis: r.revert.shieldBasis ?? "aggregate" } : {}),
        ...(returnSpec ? { departedAt: n(saved.startedAt ?? saved.departedAt), returnQuietSince: n(returnQuietStart),
          returnNotBefore: n(returnQuietStart + returnSpec.quietSeconds),
          forceReturnAt: n(saved.expiry?.at ?? saved.timing?.forceReturnAt),
          burnEndsAt: n(saved.burnEndsAt ?? saved.timing?.burnEndsAt), objectiveReturnBy: n(returnSpec.returnBy),
          forecastRegainAt: n(saved.forecastRegainAt ?? saved.timing?.forecastRegainAt),
          forecastRegainKind: saved.forecastRegainKind ?? saved.timing?.forecastRegainKind ?? null,
          nextReturnCheckAt: n(saved.checkAt ?? saved.nextCheckAt),
          shieldGate: returnSpec.shieldAtLeast ?? null } : {}) };
    });
    const dwell = (state, moduleId = null) => ({ moduleId, since: n(state.captureSince), progressSeconds: n(state.captureProgress),
      requiredSeconds: n(rules.looseCaptureDwell), deadlineAt: finite(state.captureSince) && finite(rules.looseCaptureDwell) ?
        n(state.captureSince + rules.looseCaptureDwell) : null });
    const loose = [...(leg.mode === "capture" && !leg.bodyId ? [dwell(own)] : []),
      ...(own.inventory || []).filter(m => m.captureState?.flight?.mode === "capture" && !m.captureState.flight.bodyId)
        .map(m => dwell(m.captureState, m.id))];
    const docking = ["rendezvous", "mutual-aid"].includes(own.docking?.kind) ? { targetId: own.docking.targetId,
      status: own.docking.status, since: n(own.docking.since), progressSeconds: n(own.docking.dwell),
      requiredSeconds: n(rules.dockDwell), deadlineAt: finite(own.docking.since) && finite(rules.dockDwell) ?
        n(own.docking.since + rules.dockDwell) : null,
      remainingSeconds: finite(own.docking.dwell) && finite(rules.dockDwell) ? n(Math.max(0, rules.dockDwell - own.docking.dwell)) : null,
      completedAt: n(own.friendlyArrival?.completedAt) } : null;
    return { at: n(at), flight: flightClock, capture: captures, responses,
      ...(loose.length ? { looseCapture: loose } : {}), ...(docking ? { docking } : {}),
      officer: { pendingApplyAt: n(own.captain?.pending?.applyAt), nextWakeAt: n(own.captain?.coalescedWake?.availableAt) },
      meaning: "Simulation seconds; own progress and gate epochs, not guaranteed completion, combat survival or next review." };
  }
  function savedReturn(ship) {
    if (ship.flightLayers && MissionLedgerMod) {
      const layer = MissionLedgerMod.flightResponse(ship);
      if (layer) return { responseId: layer.ownerId, endsAt: layer.expiry.at, ...MissionLedgerMod.flightUnder(ship, layer) };
    }
    const reactions = ship.captain?.responseState?.[0]?.monitor?.reactions || {};
    if (reactions.evasion?.active && reactions.evasion.restores) return reactions.evasion.restores;
    const pending = reactions.escapeReturn;
    if (pending?.restores?.flight) return { ...pending, flight: {
      ...pending.restores.flight, startedAt: pending.restores.startedAt }, progress: pending.restores.progress };
    if (SystemPrimitivesMod)
      return SystemPrimitivesMod.continuingGuidance(ship, { includeWork: false });
    return { flight: ship.flight, progress: ship.flightProgress };
  }
  function resumeSummary(ship, saved = savedReturn(ship), forecast = null) {
    const flight = saved?.flight;
    if (!flight) return { status: "unavailable", reason: "no-saved-flight" };
    const legs = flight.mode === "sequence" ? flight.legs.slice(saved.progress?.index ?? 0) : [flight];
    const powered = legs.some(l => l.mode !== "coast");
    const missingDrive = powered && !(ship.inventory || []).some(m => m.type === "drive" && m.hp > 0);
    const target = legs.find(l => l.bodyId || l.shipId || l.contactId || l.cargoId);
    return { mode: flight.mode, ...(flight.mode === "sequence" ? { remainingLegs: legs.map(l => l.mode) } : {}),
      ...(target ? { targetId: target.bodyId || target.shipId || target.contactId || target.cargoId } : {}),
      clocks: forecast?.variant && forecast.variant !== "restore" ? "fresh-guidance" : "saved",
      status: missingDrive ? "blocked" : forecast?.status === "validated" ? "forecast-admitted" :
        forecast?.status === "blocked" ? "blocked" : "recheck-at-return",
      ...(missingDrive ? { reason: "no-live-drive", recovery: "Powered return is impossible; request an own rendezvous/drive transfer or retain ballistic flight." } :
        forecast?.status === "blocked" ? { reason: forecast.reason } : {}) };
  }
  function autonomySummary(ship, program = ship.captain?.program || standingOrders()) {
    if (!Array.isArray(program.authority?.flightModes) || !Array.isArray(program.authority?.systems))
      return { source: "unavailable", line: "Authority unavailable; inspect captain-timeline." };
    const native = ship.officerRouting?.mode === "captain-default" && program.orders === defaultOrders;
    if (native) program = compile({ orders: defaultCaptainOrders }, ship);
    const live = (ship.inventory || []).filter(m => m.hp > 0), authority = program.authority;
    const effective = { flightModes: authority.flightModes.filter(mode => mode === "coast" || live.some(m => m.type === "drive")),
      systems: authority.systems.filter(type => live.some(m => m.type === type)),
      moduleSystems: authority.moduleMissions ? [...new Set(live.map(m => m.type))]
        .filter(type => !authority.moduleSystems || authority.moduleSystems.includes(type)) : [],
      separate: !!authority.separate, dock: !!authority.dock, amendOrders: !!authority.amendOrders };
    const responses = program.responses || [];
    const next = responses.slice(0, 4).map(r => {
      const writes = [...new Set([...Object.keys(r.orders?.systems || {}), ...Object.keys(r.orders?.moduleMissions || {})
        .map(id => live.find(m => m.id === id)?.type || `unavailable:${id}`),
        ...(r.ranging ? ["sensor"] : []), ...(r.steadyShield || r.shieldFacing ? ["shield"] : []),
        ...(r.fireQuality || r.coldHunter ? ["laser", ...((r.fireQuality || r.coldHunter).sensorModuleIds?.length ? ["sensor"] : [])] : []),
        ...(r.payloadDefense ? ["laser", "shield"].filter(type => r.payloadDefense[type]) : []),
        ...(r.protectedTerminal ? effective.systems : []),
        ...(r.orders?.flight || r.escape || r.evasion || r.cover || r.laneClearance || r.launch || r.pickupEscape?.allowFlightChange ||
          r.heatGuard || r.protectedTerminal || r.payloadDefense?.evade || r.fireQuality?.lateral ? ["flight"] : [])])];
      const blockedWrites = writes.filter(type => type === "flight" ? !effective.flightModes.length ||
        !live.some(m => m.type === "drive") && (r.orders?.flight?.mode !== "coast" || r.escape || r.evasion) :
        !effective.systems.includes(type) && !effective.moduleSystems.includes(type));
      const latch = ship.captainReview?.responses?.[r.id], cooldown = r.cooldown ?? r.evasion?.cooldown ?? r.payloadDefense?.cooldown ??
        r.fireQuality?.cooldown ?? r.coldHunter?.cooldown;
      const restores = r.evasion && r.evasion.return !== false || r.laneClearance || r.protectedTerminal || r.payloadDefense?.evade ||
        r.escape?.return || r.cover?.resume || r.cover?.return || r.fireQuality?.lateral;
      return { id: r.id, when: r.when, writes,
        ...(restores ? { resumes: resumeSummary(ship) } : {}),
        ...(blockedWrites.length ? { blockedWrites } : {}),
        ...(latch?.schemaSuspension ? { blocked: "schema-suspended" } : {}),
        ...(Number.isFinite(latch?.at) && Number.isFinite(cooldown) ? { cooldownEndsAt: latch.at + cooldown } : {}) };
    });
    const watch = program.mode !== "hold" && program.watch, wake = watch?.wakeWhen?.[0], choice = watch?.options?.[0];
    const watchNext = wake ? `wake:${wake.id}(${wake.condition?.type || "delivered text predicate"})→within authority` :
      choice ? `review:${choice.id}(${choice.chooseWhen.slice(0, 48)})→offer ${choice.action?.verb ||
        [...Object.keys(choice.change?.systems || {}), ...(choice.change?.flight ? ["flight"] : []),
          ...(choice.change?.moduleMissions || choice.change?.resetModuleMissions ? ["modules"] : [])].join("+") || "prepared change"}` : "none";
    const modelWatch = program.mode === "hold" ? "disabled" : native ? "native-events" : watch ? "configured" : "not-configured";
    const coverageLine = responses.length || watch || native || program.mode === "hold" ?
      `Reflex:${responses.length}/model:${modelWatch === "not-configured" ? "off" : modelWatch}; ` : "";
    return { source: native ? "native-defensive" : program.authoritySource || "installed",
      reflexes: responses.length, modelWatch,
      authority: effective, next, omittedTriggers: Math.max(0, responses.length - next.length),
      modelWakes: program.mode === "hold" ? [] : native ? ["material own damage/fresh delivered threat/capability or objective risk"] :
        (program.watch?.wakeWhen || []).slice(0, 4).map(r => ({ id: r.id, condition: r.condition || r.description })),
      ...(ship.captain?.pending ? { pendingApplyAt: ship.captain.pending.applyAt } : {}),
      ...(ship.captain?.coalescedWake ? { pendingWakeAt: ship.captain.coalescedWake.availableAt } : {}),
      line: coverageLine + `Auto ${effective.systems.join("/") || "none"}; modules ${effective.moduleSystems.join("/") || "none"}; ` +
        `flight ${effective.flightModes.length > 4 ? `delegated(${effective.flightModes.length} modes)` : effective.flightModes.join("/") || "commander"}; next ` +
        (next.slice(0, 2).map(r => `${r.when}→${r.blocked ? r.blocked : r.writes.filter(type => !r.blockedWrites?.includes(type)).join("+") || "blocked"}` +
          (r.blockedWrites?.length ? ` (${r.blockedWrites.join("+")} unavailable)` : "") +
          (r.resumes ? `; resume ${r.resumes.remainingLegs?.join("→") || r.resumes.mode} (${r.resumes.reason || r.resumes.status})` : "")).join("; ") ||
          (native ? "material own event→defensive systems" : watchNext)),
      ...(ship.captain?.capabilityRecovery?.status === "terminated" ?
        { capabilityLoss: { missing: ship.captain.capabilityRecovery.missing, fallback: ship.captain.capabilityRecovery.fallback } } : {}) };
  }
  return { presets, deterministicPresets, reflexPresets, liveCoverage, damageReport, mutualAidProblem, validateEvasion, validateDepletion, depletionDefaults, depletionGate, conditionTypes, optionKinds, get actionFields() { return templateFields(); }, actionAuthority, compile, tacticalOptions, validateWatch, validateCondition, validateAction, resumeSummary, savedReturn, watchDecisionSeconds, watchRangeDistance,
    validateHardware, validateOperationalResponse, projectAuthority, departurePermission, permits, subset, intersect, evasionBudgetProblem, objectiveWork, evaluate, contactBandMatches, bindActions, shieldFraction, shieldReserve, sampleShieldBanks, protectiveCoverage, presetUsage, quickPresets, coverOrders,
    validateEscape, bearingInput, escapeFlight, escapeRank, resolveEscape, openingAlternatives, escapeEvents, presetOrders, presetParams, addOnPresets, defaultOrders, holdOrders, standingOrders, defaultProgram, programRouting, defaultCaptainOrders, reflexOrders, needsCompile, programClass, compactPolicyCard, doctrineSummaries, effectivePreview, lastIntervention, tacticalBriefing, deterministicOrders, deterministicProgram,
    compileContactWatch, isContactWatch,
    shieldOnFireBase, shieldBases, projectModuleMissions, moduleMissionKeys, presetPatch, components, responseOrders,
    strikePolicy, validateStrikePolicy, strikeTarget, coordinatePreserveWorker,
    validateRearm, rearmPolicy, rearmLabel, refreshResponseReadiness, noteResponseFiring, policyCard, rehearse,
    returnProblem, returnSpec, returnLimits, returnLabel, defensiveShield, clocks, autonomySummary, patternDoctrine };
});
