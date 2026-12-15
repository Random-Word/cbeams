(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsCaptainSchema = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  const DEFAULT_MD1_TURN_LIMIT = 10, DEFAULT_MD1_RESERVE = 3;
  const DEFAULT_MD1_RESERVE_SIGNALS = Object.freeze([
    "incoming-beams", "damage", "capability-lost", "shield-low", "flight-failed", "cargo",
  ]);
  const MD1_RESERVE_SIGNALS = Object.freeze([...DEFAULT_MD1_RESERVE_SIGNALS,
    "contact-within", "contact-band", "navigation-danger", "doctrine-fault", "orders", "flight-complete",
  ]);
  function md1Policy(program, limit = DEFAULT_MD1_TURN_LIMIT) {
    return { limit, reserve: Math.min(limit, program?.watch?.reserveDecisions ?? DEFAULT_MD1_RESERVE),
      reserveSignals: program?.watch?.reserveSignals ?? DEFAULT_MD1_RESERVE_SIGNALS };
  }
  const watchAxisPattern = "^[a-z][a-z0-9-]{0,23}$";
  function orderAxis(orders) {
    const keys = Object.keys(orders || {});
    if (keys.length !== 1) return "action";
    if (keys[0] === "doctrine" || keys[0] === "flight") return keys[0];
    if (keys[0] !== "systems") return "action";
    const systems = Object.keys(orders.systems || {});
    if (systems.length !== 1) return "action";
    return ({ laser: "target", deceiver: "ew", sensor: "sensor", shield: "shield" })[systems[0]] || "action";
  }
  function optionAxis(option) {
    if (option.axis) return option.axis;
    if (option.doctrine !== undefined) return "doctrine";
    if (option.change) return orderAxis(option.change);
    const verb = option.action?.verb;
    if (["laser-target", "laser", "weapons-free"].includes(verb)) return "target";
    if (verb === "hold-fire") return "posture";
    if (verb === "point") return orderAxis({ systems: { [option.action.system]: {} } });
    if (verb?.startsWith("sensor")) return "sensor";
    if (verb?.startsWith("shield")) return "shield";
    if (verb?.startsWith("deceiver")) return "ew";
    if (["evade", "coast", "orbit", "rendezvous", "intercept", "tail", "escape", "resume", "screen",
      "rejoin", "break-off", "abandon-capture", "resume-capture"].includes(verb)) return "flight";
    return "action";
  }
  function watchAxes(watch) {
    const options = watch?.options || [], verbs = watch?.verbs || [];
    if (!options.some(o => o.axis !== undefined || o.doctrine !== undefined)) return [];
    return [...new Set([...options.map(optionAxis), ...verbs.flatMap(verb => verb === "point" ?
      ["target", "sensor", "shield"] : [optionAxis({ action: { verb } })])])];
  }
  const copy = v => {
    if (v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(copy);
    const out = {};
    for (const k of Object.keys(v)) if (v[k] !== undefined) out[k] = copy(v[k]);
    return out;
  };
  const object = v => v && typeof v === "object" && !Array.isArray(v);
  const hashValue = typeof module === "object" && module.exports ? require("./json-snapshot.js").hashValue : null;
  const policyHash = value => hashValue ? hashValue(value, { sortKeys: true }) : null;
  const MissionLedger = typeof module === "object" && module.exports ? require("./mission-ledger.cjs") : null;
  const Primitives = typeof module === "object" && module.exports ? require("./system-primitives.js") : null;

  const presets = ["excavate-under-fire", "escort", "strike", "picket", "hold-and-defend", "withdraw", "sustained-cover", "evade-and-shield", "evade-on-fire", "withdraw-on-fire", "escape-on-pickup", "evade-and-return", "depletion-under-fire", "shield-on-fire", "hold-site", "hold-station", "clear-fire-lane", "launch-on-threat", "range-the-shooter", "payload-defense", "protected-terminal", "steady-shield", "heat-guard", "fire-quality", "cold-hunter", "mutual-aid", "extractor-evac", "armed-escort"];
  // Deterministic presets need no Decision1 watch or model compilation when orders text is omitted.
  const deterministicPresets = ["evade-and-shield", "evade-on-fire", "withdraw-on-fire", "escape-on-pickup", "evade-and-return", "depletion-under-fire", "shield-on-fire", "hold-site", "hold-station", "clear-fire-lane", "launch-on-threat", "range-the-shooter", "payload-defense", "protected-terminal", "steady-shield", "heat-guard", "fire-quality", "cold-hunter", "mutual-aid", "extractor-evac", "armed-escort"];
  const quickPresets = deterministicPresets.filter(name =>
    !["evade-and-return", "hold-station", "fire-quality", "cold-hunter"].includes(name));
  // Composable safety add-ons: never suggested as a substitute defence for missing hardware.
  const addOnPresets = ["heat-guard", "depletion-under-fire", "mutual-aid"];
  const presetOrders = {
    "evade-and-shield": "Deterministic evade-and-shield reflexes: face shields toward received fire and choose the body-clear escape with the best delivered-threat separation before shield reserve exhaustion.",
    "mutual-aid": "Offer receiver-local forecast-checked rescue to an authenticated drive-loss distress; rendezvous, couple and merge into this powered hull only after the stranded captain assigns it. Preserve prior flight/clocks or take public-surface recovery.",
    "evade-on-fire": "Deterministic evade-on-fire: bounded lateral burn on received beams or own damage using fresh receiver-local direction only, then resume prior flight with its clocks; no shield writes.",
    "withdraw-on-fire": "Open range on new own damage or an optional low shield reserve. Choose a body-clear burn using received fire or a fresh delivered track. Do not return unless requested.",
    "escape-on-pickup": "Once per confirmed own pickup in layer zero, leave on a body-clear outward escape heading. Requires operational capture hardware and drive.",
    "evade-and-return": "Opt-in bounded evade-and-return on the commander-selected delivered-evidence trigger. Admit only a useful escape and feasible saved-task return within displacement, duration, heat, public-clearance and objective-cost limits; no survival promise or shield writes.",
    "depletion-under-fire": "Opt-in lateral evasion when own observed module losses or a low shield bank coincide with sustained received fire; body-clear forecast, delegated departure and objective limits apply; no new authority.",
    "shield-on-fire": "Deterministic shield-on-fire: face all determinable shield arcs toward fresh own received fire, laser-synchronized by default; restore exact prior settings after quiet; flight/capture unchanged.",
    "hold-site": "Deterministic hold-site: face all determinable shield arcs toward fresh own received fire on beams, damage or low bank, laser-synchronized on armed hulls; restore exact prior settings after quiet; flight/capture unchanged.",
    "extractor-evac": "Face steady shields toward delivered threats. Hold capture unless reserve is critical or internal damage occurs and emergency departure was delegated.",
    "armed-escort": "Face laser-synchronized shields toward delivered threats and temporarily widen or re-cue a stale narrow sensor track; retain flight and weapons orders.",
    "hold-station": "Hold the commander-selected station; lasers auto with the selected priority; shields sync-open with lasers even under fire (steady without lasers).",
    "clear-fire-lane": "Clear a friendly-blocked firing lane with a bounded rated lateral burn; preserve capture and resume prior flight/clocks.",
    "launch-on-threat": "Launch a payload strike on delivered protected-hull fire/damage or a nearby delivered enemy ranged track; ordinary guidance and fuse rules.",
    "range-the-shooter": "Temporarily cue fresh received-fire bearings or widen/search a lost delivered sensor cue; preserve independent search, restore prior settings.",
    "payload-defense": "Deterministic payload-defense: on a fresh delivered closing track with band evidence, direct lasers toward it, face shields and optionally burn clear; hold while it persists, then restore prior settings; capture clocks unchanged.",
    "protected-terminal": "Protect the assigned strike: passive sensors, no laser/shield emission or jamming, narrow target-facing concealment. Jink only on fresh own received fire or damage, then resume the saved terminal leg/clocks; ordinary fuse/arming rules. Nearby tracks or active emitters do not prove tracking.",
    "steady-shield": "Deterministic steady-shield for laserless hulls: face shields toward fresh received fire, else the most urgent fresh delivered track; restore prior settings when quiet; flight, sensors and capture unchanged; no attack actions.",
    "heat-guard": "Deterministic heat-guard: when own drive heat reaches heatAbove on an emergency-power flight, re-issue the same flight at rated power keeping its clocks (optionally coast if that cannot validate); recorded and reported.",
    "fire-quality": "Opt-in fire-quality: after consecutive poor/occluded own firing forecasts for the authored dwell, try only authored actions in order on named modules; bounded temporary writes restore unless superseded. No laser energy reserve or survival guarantee.",
    "cold-hunter": "Opt-in cold-hunter: keep named lasers withheld until fresh delivered hypotheses meet authored isolation, sigma, closing/range and ordinary fire gates. Named sensors stay passive until actual own first fire; never activate automatically."
  };
  const reflexOrders = "Deterministic prepared responses: each acts on its own trigger and changes only its named fields.";
  const defaultOrders = "Execute assigned flight and system orders; retain them unless an authorized contingency applies.";
  const holdOrders = "Retain assigned orders; model captains disabled by commander.";
  const defaultCaptainOrders = "No commander text orders for this hull. Keep the assigned flight and systems unless this receiver's " +
    "delivered evidence shows a threat to the hull or its task; then adjust installed defensive systems or report to the commander (for example shields facing received " +
    "fire). Laser fire intent is commander-owned: do not retarget or rewrite laser orders without explicit delegation. Navigation is not delegated: never replace flight, evade, separate, or invent a route. Request commander orders for an idle or drifting hull. Received beams and damage mean directed energy reached this hull from " +
    "about the received bearing even without range or identity. When you retain, say which evidence you weighed.";

  const components = program => Array.isArray(program?.preset) ? program.preset : program?.preset ? [program.preset] : [];
  const deterministicOrders = program => components(program).map(name => presetOrders[name]).join("\n");
  function matchesGeneratedOrders(orders, generated) {
    if (orders === generated) return true;
    if (!/no model|No model|or model officers/.test(orders)) return false;
    // Older saved programs retain their generated text and compiled provenance.
    return orders.replace(/(reflexes|prepared responses) only:/g, "$1:")
      .replace(/promise, shield writes or model officers\./g, "promise or shield writes.")
      .replace(/ or model officers\.|; no model(?: officers)?\./g, ".")
      .replace(/ No model\./g, "")
      .replace(/no model or new authority/g, "no new authority") === generated;
  }
  function tacticalBriefing(program) {
    if (program?.briefing) return program.briefing;
    const orders = program?.orders;
    return orders && ![defaultOrders, defaultCaptainOrders, holdOrders].includes(orders) &&
      !matchesGeneratedOrders(orders, reflexOrders) && !matchesGeneratedOrders(orders, deterministicOrders(program)) ? orders : null;
  }
  function standingOrders() {
    return { orders: defaultOrders, reviewSeconds: 30, responses: [],
      authority: { flightModes: [], systems: [] }, fallback: "continue" };
  }
  function defaultProgram(program) {
    return (!program || program.orders === defaultOrders) && !program?.watch &&
      !program?.responses?.length && !program?.doctrines?.length && !program?.preset &&
      program?.authoritySource !== "explicit" && program?.mode !== "hold";
  }
  function programRouting(program, capabilities) {
    const watch = !!program?.watch, held = program?.mode === "hold", deterministicOnly = !!capabilities?.deterministicOnly;
    const exceptionFallback = !held && !!capabilities?.conversation && !deterministicOnly;
    return { mode: deterministicOnly ? "deterministic-only" : held ? "hold/no-captain" :
      exceptionFallback && defaultProgram(program) ? "captain-default" : watch ? "watch-enabled" : "deterministic",
      exceptionFallback, modelEnabled: !held && !deterministicOnly && (exceptionFallback || watch && capabilities?.choice !== false) };
  }
  function deterministicProgram(program) {
    const orders = program?.orders;
    if (!orders) return false;
    const names = components(program);
    return names.length ? names.every(name => deterministicPresets.includes(name)) &&
      matchesGeneratedOrders(orders, deterministicOrders(program)) : matchesGeneratedOrders(orders, reflexOrders);
  }
  function watchDecisionSeconds(program) {
    return program.watch?.decisionSeconds ??
      (deterministicProgram(program) ? Math.max(program.reviewSeconds, 30) : program.reviewSeconds);
  }
  function needsCompile(program) {
    return !!program?.orders && program.mode !== "hold" && !program.compiled && program.orders !== defaultOrders &&
      program.orders !== defaultCaptainOrders && !deterministicProgram(program);
  }
  // An installed program without a compilation record is never pending planning compile.
  function programClass(program, { compilation, conversation, compiler, installed = false, deterministicOnly = false } = {}) {
    if (deterministicOnly) conversation = false;
    const reflexes = program?.responses?.length || 0, held = program?.mode === "hold";
    const options = held ? 0 : program?.watch?.options?.length || 0, wakes = held ? 0 : program?.watch?.wakeWhen?.length || 0;
    const status = compilation?.status;
    const compile = held || ["held", "deterministic"].includes(status) ? "not-required" :
      ["pending", "compiling", "compiled", "failed", "unavailable"].includes(status) ? status :
      program?.compiled ? "compiled" : installed ? "installed" :
      needsCompile(program) ? compiler === false ? "unavailable" : "pending-validate" : "not-required";
    const tier = held ? "hold" :
      ["pending-validate", "pending", "compiling"].includes(compile) || compile === "unavailable" && !status ? "prose-pending-compile" :
      program?.watch ? "md1-watch" :
      reflexes || program?.doctrines?.length || components(program).some(name => deterministicPresets.includes(name)) ? "deterministic" :
      conversation === true ? "captain-default" : "core";
    const exceptionFallback = !held && conversation === true;
    const posture = held ? "Hold (commander only)" : deterministicOnly ? "Deterministic only" :
      tier === "md1-watch" ? `Contact watch (MD-1 + Luna${conversation === false ? " offline" : ""})` :
      conversation === false ? "Standing (model officers offline)" : "Standing (MD-1 + Luna)";
    const r = `${reflexes} reflex${reflexes === 1 ? "" : "es"}`;
    const line = {
      hold: `${posture}; no model wakes; ${r}${reflexes ? " act only on their triggers" : ""}`,
      "prose-pending-compile": compile === "unavailable" ?
        "prose cannot compile: no captain compiler is configured; use responses, preset evade-and-shield without orders, or hold" :
        compile === "pending-validate" ?
        "prose pending compile: validate_draft compiles it; installed flight, systems and reflexes act until a compiled program is sealed" :
        "prose compilation pending; installed flight, systems and reflexes act now",
      "md1-watch": `${posture}: ${options} option${options === 1 ? "" : "s"}, ${wakes} wake${wakes === 1 ? "" : "s"}; ${r}`,
      deterministic: `${posture}: ${r}`,
      "captain-default": `${posture}: systems only; navigation not delegated; wakes on material own events`,
      core: posture,
    }[tier];
    return { tier, compile, reflexes, options, wakes, exceptionFallback, posture,
      modelWakes: !deterministicOnly && (exceptionFallback || tier === "md1-watch" || tier === "prose-pending-compile"), line };
  }
  function presetParams(name) {
    if (name === "extractor-evac") return ["allowFlightChange"];
    if (name === "armed-escort") return [];
    if (name === "mutual-aid") return ["maxDetourKm", "maxAwaySeconds", "minClearanceKm", "maxPower", "emergencyPower", "abandonCapture"];
    if (name === "fire-quality") return ["moduleIds", "contactIds", "probabilityFloor", "belowSeconds", "maxGapSeconds", "maxAgeSeconds",
      "actions", "sensorModuleIds", "width", "lateral", "allyIds", "duration", "cooldown", "maxCount"];
    if (name === "cold-hunter") return ["moduleIds", "sensorModuleIds", "contactIds", "isolationKm", "maxSigmaKm", "rangeKm",
      "minClosingKmS", "maxAgeSeconds", "allowSingleContact", "cooldown", "maxCount"];
    if (name === "evade-and-return") return ["trigger", "shieldFraction", "shieldBasis", "contactBand", "budget",
      "power", "duration", "cooldown", "maxCount", "allowFlightChange", "whileExtracting", "preserveWorkerId"];
    if (name === "clear-fire-lane") return ["power", "maxSeconds", "cooldown", "maxCount", "allowFlightChange"];
    if (name === "launch-on-threat") return ["protectedIds", "point", "rangeKm", "maxAgeSeconds", "horizon", "fuseRadius", "fuseMaxSigma", "fuseMaxAge", "arm", "armRange", "cooldown", "maxCount", "allowFlightChange"];
    if (name === "range-the-shooter") return ["duration", "duty", "width", "active", "cooldown", "maxCount", "reacquire", "maxWidth", "groupIds"];
    if (name === "payload-defense") return ["band", "requireBands", "minConfidence", "rangeKm", "maxAgeSeconds", "minClosingKmS", "ttcaSeconds", "missKm",
      "laser", "shield", "evade", "power", "evadeSeconds", "duration", "cooldown", "maxCount", "allowFlightChange", "urgentThreatFallback", "uncertaintySigma", "weakPayloadFallback", "return"];
    if (name === "protected-terminal") return ["width", "concealBands", "maxAgeSeconds", "power", "evadeSeconds", "cooldown", "maxCount", "allowFlightChange"];
    if (name === "steady-shield") return ["maxAgeSeconds", "rangeKm", "duration", "cooldown", "maxCount"];
    if (name === "heat-guard") return ["heatAbove", "fallback"];
    if (name === "evade-on-fire") return ["power", "duration", "cooldown", "maxCount", "allowFlightChange", "whileExtracting", "preserveWorkerId", "direction", "return"];
    if (name === "withdraw-on-fire") return ["minHpLoss", "shieldFraction", "shieldBasis", "evadeSeconds", "allowFlightChange", "whileExtracting", "return", "shield"];
    if (name === "escape-on-pickup") return ["heading", "allowFlightChange"];
    if (name === "depletion-under-fire") return ["depletion", "power", "duration", "cooldown", "maxCount", "allowFlightChange", "whileExtracting", "preserveWorkerId"];
    if (name === "hold-station") return ["bodyId", "friendlyId", "offset", "priority"];
    if (name === "shield-on-fire") return ["clearSeconds", "shieldMode", "facing"];
    if (name === "hold-site") return ["shieldFraction", "shieldBasis", "clearSeconds", "shieldMode", "facing", "escapeBelow", "evadeSeconds", "return", "allowFlightChange", "withdrawal"];
    if (name === "evade-and-shield") return ["bodyId", "shieldFraction", "shieldBasis", "reserveSeconds", "clearSeconds", "resume", "return", "evadeSeconds", "shieldMode", "allowFlightChange", "whileExtracting", "preserveWorkerId"];
    if (name === "sustained-cover") return ["point", "bodyId", "shieldFraction", "shieldBasis", "reserveSeconds", "clearSeconds", "resume", "return", "evadeSeconds", "shieldMode", "allowFlightChange", "whileExtracting", "preserveWorkerId"];
    return [...(name === "excavate-under-fire" ? ["bodyId"] : name === "hold-and-defend" ? ["point", "bodyId"] : name === "escort" ? ["friendlyId", "evadeSeconds"] :
      name === "strike" ? ["contactId", "rangeKm", "horizon", "evadeSeconds"] :
        name === "withdraw" ? ["point", "bodyId"] : ["point", "bodyId", "evadeSeconds"]), "hpLossFraction", "shieldFraction", "shieldBasis", "threatRangeKm", "shieldMode"];
  }

  const ESCAPE_BEARING_FRESH_SECONDS = 30, ESCAPE_CLOSING_TOLERANCE_KM = 50;
  const shieldBases = ["aggregate", "weakest", "lowest", "facing"];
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
      const pts = standing?.points;
      if (!pts?.length || time < pts[0].time - 1e-8 || time > pts.at(-1).time + 1e-8) return null;
      const i = pts.findIndex(p => p.time >= time);
      if (i <= 0) return pts[0];
      const a = pts[i - 1], b = pts[i], q = (time - a.time) / (b.time - a.time);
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

  function savedReturn(ship) {
    if (ship.flightLayers && MissionLedger) {
      const layer = MissionLedger.flightResponse(ship);
      if (layer) return { responseId: layer.ownerId, endsAt: layer.expiry.at, ...MissionLedger.flightUnder(ship, layer) };
    }
    const reactions = ship.captain?.responseState?.[0]?.monitor?.reactions || {};
    if (reactions.evasion?.active && reactions.evasion.restores) return reactions.evasion.restores;
    const pending = reactions.escapeReturn;
    if (pending?.restores?.flight) return { ...pending, flight: {
      ...pending.restores.flight, startedAt: pending.restores.startedAt }, progress: pending.restores.progress };
    if (Primitives) return Primitives.continuingGuidance(ship, { includeWork: false });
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

  function doctrineSummaries(program, state) {
    const active = state?.active ?? program?.doctrine;
    return (program?.doctrines || []).map(({ id, description }) =>
      ({ id, active: id === active, ...(description !== undefined ? { description } : {}) }));
  }

  function commandFor(shipId, orders) {
    const { captain, messages, separations, doctrine, patternDirectives, ...patch } = orders;
    return { groups: [{ shipIds: [shipId], ...patch },
      ...(separations || []).filter(s => s.orders).map(s => ({ shipIds: [s.childId], ...copy(s.orders) }))],
      ...(separations ? { reconfigure: separations.map(({ orders: childOrders, ...op }) =>
        ({ kind: "separate", shipId, ...copy(op) })) } : {}) };
  }

  return {
    DEFAULT_MD1_TURN_LIMIT, DEFAULT_MD1_RESERVE, DEFAULT_MD1_RESERVE_SIGNALS, MD1_RESERVE_SIGNALS, md1Policy,
    watchAxisPattern, orderAxis, optionAxis, watchAxes,
    policyHash, presets, deterministicPresets, quickPresets, addOnPresets,
    presetOrders, reflexOrders, defaultOrders, holdOrders, defaultCaptainOrders, tacticalBriefing,
    standingOrders, components, deterministicOrders, deterministicProgram, watchDecisionSeconds, defaultProgram, programRouting, needsCompile,
    programClass, presetParams, ESCAPE_BEARING_FRESH_SECONDS, ESCAPE_CLOSING_TOLERANCE_KM, shieldBases,
    RETURN_DEFAULTS, RETURN_LIMITS, returnLimits, returnProblem, returnSpec, returnLabel,
    objectiveWork, escapeRank, savedReturn, resumeSummary, doctrineSummaries, commandFor
  };
});
