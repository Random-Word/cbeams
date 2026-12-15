"use strict";
function create(ctx, deps) {
function programGuide() {
  return { template: { ...ctx.standingOrders(), reviewSeconds: 15, watch: { options: [], wakeWhen: [] } },
    required: deps.Commands.captain.required,
    commanderTool: "set_captain_orders({ships,orders,snapshotId,preset?,params?,watch?,responses?,reviewSeconds?,authority?,draftId?}) drafts only; validate_draft then seal_draft installs.",
    presets: deps.Orders.presets,
    optionExample: { id: "evade", label: "Evade", chooseWhen: "Incoming fire makes excavation unsafe.",
      action: { verb: "evade", from: "bearing:incoming", seconds: 30 } },
    actionLanguage: { option: "{id,label,chooseWhen,action:<template>,precondition?} OR {id,label,chooseWhen,change:<concrete own orders>,precondition?}",
      precondition: "contact-within:{type,rangeKm,maxAgeSeconds?} or incoming-beams:{type}; evaluated before offering. Preset track evasion defaults to within2000km.",
      surfaceSafety: "Core safety preempts models unless the receiver-local standing forecast clears public surfaces. If rated radial braking fails, search bounded radial/tangential rated/emergency burns; install the best body-clear or strictly improving best-effort escape. Only that generated improving core escape may pass an impact-only gate; forecast/risk remains must-see. Running escapes coalesce; safe saved flight resumes with original clocks, otherwise retain escape or a safe hold. No collision immunity.",
      templates: deps.Orders.actionFields,
      values: { "shield-schedule.preset": "alternate-pairs | all-on | facing:incoming",
        "sensor.mode": "auto | off | fixed | track", "point.system": "sensor | laser | shield | deceiver",
        "intercept.profile": "rendezvous(default) | least-time | combat-flyby; horizon only for explicit fast/flyby profiles",
        defaults: "evade60s; body orbit80km; intercept range100km, fast horizon600s; tail5000km; shield cycle2s" },
      effects: "Rejoin and screen use this match's friendly navigation: exact current allied kinematics. Rendezvous intercept approaches from the receiver's current side and matches velocity. Fast/flyby profiles do not promise eligible shots.",
      referents: { from: "nearestContact | contact:<id> | bearing:incoming",
        to: "point:<fleet point id> | body:<public body id>", site: "current | body:<id>",
        targets: "auto | nearestContact | contact:<id>", target: "contact:<id> | body:<id> | bearing:incoming (verb-specific)",
        ship: "Exact received friendly navigation ID" },
      hooks: "Receiver-local ranged contacts and friendly navigation must be same-layer and ≤30s old. nearestContact uses fresh ranged evidence; bearings provide direction only. Current site comes from own capture or original directive. Public bodies and commander points are not hidden enemy state.",
      limits: "16 named options, 16 wake conditions, 16 points. Reviews default15s (tool5–600). The catalogue sorts verb/ID, caps64 concrete alternatives, and records missing-hook/authority/overflow reasons; continue/wake-captain are built in. Deterministic fallback retains orders or selects the first prepared event response.",
      presets: { "excavate-under-fire": "optional bodyId (default: current/assigned site),hpLossFraction,shieldFraction,threatRangeKm",
        "mutual-aid": "Powered hull: maxDetourKm:2000,maxAwaySeconds:180,minClearanceKm:2,maxPower:1,emergencyPower:false,abandonCapture:false. Delivered authenticated own-telemetry distress, not allied health inspection; target awards one feasible bidder by earliest forecast completion then ID. Ordinary rendezvous +10s dock; keep saved flight/clocks or forecast-checked recovery at combined mass. Includes30s post-dock forecast, not survival guarantee. abandonCapture:true explicitly permits excavation departure.",
        "evade-on-fire": "Drives required; no shield writes. Defaults: lateral jink, return:true, power:1,duration:10,cooldown:30,maxCount:3. Use direction:'away' for open-range evasion, return:false for no automatic resume. Capture hulls require allowFlightChange:true and burn authority. whileExtracting:'hold' preserves unfinished site work.",
        "withdraw-on-fire": "Live drive. Own damage minHpLoss:.01 or optional shieldFraction with shieldBasis:'aggregate'|'any-facing'. Body-clear opening burn evadeSeconds:60 (10–180), no return unless return:true. Capture hulls default to allowFlightChange:false and whileExtracting:'never'; other hulls default to 'any'. Use shield:false to leave shield facing untouched or shield:true to authorize overriding it.",
        "escape-on-pickup": "Live capture and drive. Once per own confirmed layer-zero pickup, escape outward on a body-clear heading (or supply finite heading radians). allowFlightChange defaults true; no automatic return.",
        "hold-station": "bodyId or friendlyId, offset:{x,y} required; optional priority:time-to-impact|nearest|threat-utility; station + auto lasers + shields sync-open with lasers even under fire (steady without lasers); no model compile when orders omitted",
        escort: "friendlyId; optional evadeSeconds,hpLossFraction,shieldFraction,threatRangeKm",
        strike: "contactId; optional rangeKm,horizon,evadeSeconds,hpLossFraction,shieldFraction,threatRangeKm",
        picket: "optional point{x,y,vx,vy,layer?} or bodyId (80 km orbit), evadeSeconds,hpLossFraction,shieldFraction,threatRangeKm",
        "hold-and-defend": "optional point{x,y,vx,vy,layer?} or bodyId (80 km orbit), hpLossFraction,shieldFraction,threatRangeKm; no params keeps the current flight",
        withdraw: "point{x,y,vx,vy,layer?} or bodyId; optional hpLossFraction,shieldFraction,threatRangeKm",
        "sustained-cover": "shieldFraction:.3,reserveSeconds:30,clearSeconds:30,resume:false; optional point/bodyId,evadeSeconds:60; face received fire, withdraw before projected reserve, optionally resume. Objective/capture hardware requires allowFlightChange:true and authority for the withdrawal mode." },
      example: { ships: ["a-1"], snapshotId: "<current>", orders: "Excavate; break away under dangerous fire and resume when clear.",
        preset: "excavate-under-fire", params: { bodyId: "<public body id>" },
        options: [{ id: "jink", label: "Jink", chooseWhen: "Received beams make excavation unsafe.",
          action: { verb: "evade", from: "bearing:incoming", seconds: 20 } }],
        wakeWhen: [{ id: "drive-lost", condition: { type: "capability-lost", capability: "drive" } }],
        merge: "Explicit options/wakeWhen/responses add to the preset's; the same id replaces a preset entry." } },
    wakeExample: { id: "shields", condition: { type: "shield-below", fraction: .3 } },
    wakeLanguage: { form: "{id,condition,authority?}; authority only narrows the program",
      budget: "Per hull, reserve urgent wakes apart from routine compilation/quiet reviews. Default rolling60s allowances: routine1, urgent2; failures spend their lane. createRuntime({wakeWindowSeconds:60..3600,wakeBudget:{routine:1..16,urgent:1..16}}) configures both. Own damage, fresh enemy entry, capability/flight failure or objective risk uses urgent; routine continuation cannot spend it. Pending recorded actions still fence another wake. Trace shows remaining lanes, next availability and suppression counts.",
      conditions: { "hp-loss": "exactly amount>0 or fraction in (0,1]", "shield-below": "fraction in (0,1]; basis?:aggregate|weakest|lowest|facing",
        "capability-lost": "capability:drive|weapon(laser)|sensor|capture|shield", "cargo-picked-up": "no parameters",
        "cargo-lost": "no parameters", "flight-failed": "no parameters", "incoming-beams": "new received bearing groups",
        "contact-within": "rangeKm>0,maxAgeSeconds?:30", "contact-at-site": "bodyId,rangeKm>0,seconds>0,maxAgeSeconds?:30",
        text: "text:yes/no condition (≤1000 chars); unsupported/unknown means no" },
      rearming: "Structured predicates wake on first satisfaction, clear/re-arm, or a further HP-loss band. Site dwell requires continuous qualifying delivered ranged estimates. Text predicates ask Decision1 each review." },
    wakeTypes: deps.Orders.conditionTypes,
    watchRequired: ["options", "wakeWhen"],
    watchVerbs: [...deps.watchVerbs], events: [...deps.events], systems: [...deps.systems],
    escalationExample: { when: "damage", minHpLoss: 5, description: "Assess mission-threatening damage within existing authority." },
    responseExample: { id: "shield-protect", when: "shield-low", shieldBelow: .45,
      description: "Shield reserve low: laser-synchronized protection and break away.",
      orders: { flight: { mode: "evasive", duration: 30 }, systems: { shield: { enabled: true, strategy: "sync-open", syncSystem: "laser" } } } },
    responseLanguage: { form: "{id,when,description,orders,minHpLoss?(damage),shieldBelow?(shield-low, required),shieldBasis?(shield-low),secondsToEmpty?(shield-draining, required),coverageBelow?(coverage-loss, required),pressureSeconds?(coverage-loss),rearm?,revert?,evasion?,contactBand?(contact-band, required)}; deterministic, no model call; evasion requires burn authority and objective departure permission",
      fireQuality: "Opt-in preset:'fire-quality',params:{probabilityFloor:.22,belowSeconds:3,actions:['hold-fire']}. moduleIds default to current live lasers, captured at install. Only ordered authored actions may execute: range (temporarily retasks named sensorModuleIds), face (pointing arc only, cannot clear an interposer), lateral ({side:-1|1,power,seconds:1–10,maxDisplacementKm≤100}; active capture held), next-target, hold-fire, ally-fix (name allyIds; already-delivered ranged fix only). ContactIds optionally authorize a priority list. Dwell requires consecutive poor/occluded receiver-local forecasts; gaps>maxGapSeconds(default2) reset it. Temporary fields restore after duration(default10), keeping newer edits. Lasers have no stored-energy bank; holding fire suppresses emission, not a fictional recharge. captain-timeline records gates, original epochs, chosen/applied writes.",
      coldHunter: "Opt-in preset:'cold-hunter',params:{isolationKm:100,maxSigmaKm:1,rangeKm:1500,minClosingKmS:1}. Named moduleIds (default current live lasers) stay withheld until fresh delivered hypotheses meet all gates and ordinary fire admission; named sensorModuleIds stay passive until actual own first fire, never auto-active. Isolation uses a 3sigma separation lower bound among fresh delivered hypotheses, not hidden fleet geometry; no companion means wait unless allowSingleContact:true. Why-not: no-isolated-contact, sigma-too-large, out-of-range, not-closing, no-eligible-shot, authority-denied. Failed gates withhold even during cooldown/exhausted engagement budget. No model or default doctrine change.",
      contingencies: "clear-fire-lane: rated lateral burn, active capture held, prior flight/clocks restored. launch-on-threat: protected own/delivered hull threat or enemy range gate, receiver-local strike with ordinary fuse/arming. range-the-shooter: temporarily replaces the selected sensor group's cue and schedule. payload-defense: fresh delivered closing track with band evidence (default warhead) inside range/closest-approach gates; lasers track threats first (urgentThreatFallback:true appends them after existing priorities), shields face them, optional bounded rated burn; held while present, then exact restore; capture clocks unchanged. steady-shield: laserless hulls face shields toward fresh received fire or the most urgent delivered track; no attack actions. officers policy is compact; rehearsal is pure; policy-detail retains the full audit.",
      rearm: "Optional {shieldAtLeast,shieldBasis?,cooldownSeconds?} or {cooldownSeconds:1–600}: replaces condition-clear re-arming, all gates required. Default shield-low clears 5 percentage points above shieldBelow, same basis. An explicit aggregate shieldAtLeast can re-arm while the lowest bank stays empty. Cooldown-only repeats while low; it measures time since the response, not physical recovery. Each shield resumes recharge after30s without hits, then12/s up to130. Re-arming never restores schedules; revert is independent.",
      evasion: "Use preset:'evade-on-fire' for {power,duration,cooldown,maxCount,allowFlightChange,whileExtracting}. whileExtracting:'hold' preserves unfinished capture/coupling; 'depart' permits the previewed clock cost. Beam/damage responses share bounded lateral burns and restore prior flight/clocks unless superseded. No shield writes. Explicit evasion needs empty orders and no escape/cover/revert. Payload strikes may instead use preset:'protected-terminal',params:{width:.2,concealBands:['drive','warhead','deceiver'],maxAgeSeconds:30,power:1,evadeSeconds:5,cooldown:30,maxCount:3}: passive/cold systems, target-facing concealment, jinks only on own delivered fire/damage; then resume strike. Cold is not invisible; no tracking inference or fuse change.",
      payloadReturn: "payload-defense params:{evade:true,allowFlightChange:true,return:{quietSeconds:10,maxAwaySeconds:60}} opts into capture-aware escape/return for loaded carriers or capture tasks. Optional return.shieldAtLeast:.7 and shieldBasis:'aggregate' add a reserve gate. Depart only for a qualifying delivered closing payload track. Save prior flight/clocks/owner; leave capture module tasks installed. Wait until burn ends and delivered threats/fire are quiet (plus optional shield gate), or attempt validated return after maxAwaySeconds. Outside operating geometry excavation pauses and unfinished coupling restarts. No return object: active capture holds. Authored contact-band escapes accept the same return mechanism.",
      siteDefense: "Departing responses accept whileExtracting:'hold' to preserve unfinished own site work. To preserve one of several selected same-site capture workers, use evade-on-fire/evade-and-shield/sustained-cover params.preserveWorkerId: that selected keeper holds, others retain their explicit departure permission. This is commander-authored coordination, not a live peer lookup or a survival guarantee; mandatory safety can override it. Explicit return may bound maxPauseSeconds, maxCouplingLossSeconds, maxContestExposureSeconds, maxObjectiveDelaySeconds and absolute simulated returnBy. Preview shows burn end, forced return check, forecast objective regain and slack; limits may force return before quiet/shield gates. No admitted forecast retains flight. Future contest/survival unknown. Returns try restore, restart-guidance and orbit-then-objective; failures retain reasons, residuals and an unsent draft_edit suggestion in control/trace.",
      conditionalStrike: "Contact-band strikes bind the freshest qualifying local ranged track. strikePolicy binding:trigger(default)|designated; designated must qualify itself. rebind:episode(default)|new-contact; new-contact explicitly permits in-flight replacement. maxFailures:1–8(default2) bounds failed flight admissions per installed response. Exhaustion suspends it and retains standing flight; CURRENT/trace name the actual forecast cause and fallback. Replace the program after a corrected preview to reset; fresh photons/new windows never reset it.",
      current: "inspect({kind:'officers',id:SHIP,facet:'current'}) first row joins physical owners, staged overrides/shadowing, native auto, predicates, physical admission and return. fields/next provide lossless snapshot/draft-pinned detail.",
      writeRouting: "Ship facet:captain-timeline joins triggers, proposed writes, current settings and attribution. An authorized whole-system write retasks existing groups and module overrides, including manually set cues and schedules. Explicit groups and moduleMissions in the same order take precedence. Range-the-shooter params.groupIds:['range'] limits writes to named groups; fire-quality range scopes sensorModuleIds. To preserve settings, omit them from captain authority or author a response that does not change them.",
      trace: "inspect({kind:'officers',id:SHIP,facet:'trace',cursor:0}) pages the unified own-hull timeline:16 retained transitions (omissions counted), delivered trigger inputs/epochs, suppression, field changes/owners, blocked or completed restoration; then current flight/settings/module tasks and shared goal/work/response clocks. Follow the returned snapshot-pinned next request. Repeated gates coalesce with first/latest inputs. Inspect history for full decisions. Opposing hulls are unavailable; destroyed own hulls remain inspectable.",
      revert: "Optional recovery phase {afterSeconds 1–600, orders | restore:'pre-response', quiet?:'beams'|'damage', shieldAtLeast?, shieldBasis?}: after quiet and any reserve gate, apply orders or restore exact prior hull/module fields still held by the response; keep newer edits. Flight/capture unchanged. Re-arm gates are independent.",
      "contact-band": "contactBand {band,minConfidence,maxAgeSeconds,rangeKm?,closing?} met by a delivered non-friendly contact whose fused band confidence reaches minConfidence (evidence age ≤ maxAgeSeconds; rangeKm/closing need a ranged estimate). Fires once per episode; re-arms when no contact still qualifies within a 20% hysteresis.",
      "shield-low": "Own live shield charge/capacity < shieldBelow in (0,1]. Fires once per crossing, before hull loss; re-arms five percentage points above shieldBelow on the same basis (capped at1), unless rearm explicitly replaces that gate. An explicit shield recovery must clear then cross its threshold; a condition already true at firing does not cause repeated firing. A repeat while its own flight still runs coalesces. shieldBasis:'weakest' uses enabled banks facing the latest own received bearing (60 s), else the weakest live shield; 'lowest' uses the most depleted live bank; 'facing' uses combined charge of enabled banks covering the latest received bearing (0 if none, aggregate without a bearing). These measure charge, not raised coverage or recent fire; use coverage-loss for that.",
      "shield-draining": "Own shield charge falling so fast that charge/(drain per second since the previous review ≥1 s earlier) < secondsToEmpty in (0,600]. Fires once per episode, before the reserve is low; re-arms when the projection reaches secondsToEmpty or charge stops falling. Coalesces like shield-low.",
      "coverage-loss": `Usable protective coverage < coverageBelow in (0,1] while under recent delivered pressure: own received beam or own HP loss within pressureSeconds (1–300, default ${deps.coveragePressureSeconds}). Coverage = charge of live banks that are enabled, raised by their own schedule and whose fixed/all-round arc covers the latest received bearing (worst of eight bearings after damage without one), over installed live shield capacity, at the worst instant of the next own schedule cycle (2–10 s). Laser-linked sync-open banks count as open while a linked laser is enabled and on schedule; track-mode banks are not counted. Exposure is not survivability: a raised but drained bank adds nothing. Fires once per episode; re-arms when coverage recovers or pressure ages out. Latency: ${deps.coverageLatency}`,
      damage: "Any new loss since it last fired, or at least minHpLoss HP.",
      "cargo-acquired": "Own occupied physical cargo slot in layer 0, not already escaping. Requires pickupEscape:{allowFlightChange,maxCount:1,heading?}; rearms after the cargo slot is emptied.",
      presets: "Compose disjoint deterministic presets as preset:['hold-site','range-the-shooter'],params:{'range-the-shooter':{duration:10}}. Overlapping flight/shield/sensor writers reject with correctiveCall; payload-defense writes no fixed field and yields any field another component already wrote that review (e.g. ['hold-site','payload-defense']). Defensive shieldMode:auto(default) sync-opens with lasers, otherwise steady; explicit steady blocks own pulses. hold-site/shield-on-fire face all known-width shields toward fresh own received beams (facing:keep opts out), preserving flight/capture and width. Quiet recovery restores exact prior settings. Same-id explicit responses replace entries.",
      inspection: "officers facet:defence pages shield banks (arc, received-bearing coverage, charge/capacity), response thresholds, exact module/field writes/owners, restore/readiness and review cadence. schedules retains the complete systems audit. Validation names hulls with NO_PREPARED_REFLEXES and a corrective preset call; CAPTAIN_LATE_DEFENCE warns when exposed hulls wait for damage/depletion. These are warnings, never auto-orders. policy separates installed/draft programs. chooseWhen is model judgment. CAPTAIN_GUIDANCE_SUPPORT_DISABLED warns if a response disables ranging/lasers on a receiver holding evidence for a friendly follower; edit that response's named fields." },
    reactionDefaults: deps.clone(deps.Reactions.defaults),
    defaultCoverage: "With a configured captain, undelegated hulls wake on material own-receiver events with defensive-system authority only: no flight, module retasking, separation or program amendments. Explicit captain orders can delegate navigation. Core public-surface braking remains independent. Quiet hulls do not compile. Per hull per rolling60s: routine1, urgent2; routine use cannot consume urgent capacity. Failures spend their lane; suppressed wakes coalesce. set_captain_orders({ships,mode:'hold',snapshotId}) disables model wakes, retaining reflexes. Fleet hold:[ids] acknowledges unchanged orders, not braking. Prose edits install an implicit watch.",
    modelRouting: "Three tiers: deterministic reflexes first; Decision1 chooses bound options or an eligible captain wake on material trigger changes, then at review cadence while a trigger stays live; the captain handles uncovered situations within own-hull authority. Refreshed estimates/IDs alone do not re-ask. No executable option or eligible wake means no MD1 request. Prose staged through set_captain_orders/validate_draft compiles asynchronously during planning, bounded at150s wall and zero simulated time. Validation adopts a durably recorded result; seal installs the reviewed compiled program. Pending/failed compilation cannot seal and leaves installed flight/systems/reflexes in force. Commander entries win matching IDs. During execution, captain actions apply at wake +5s per tool round, maximum10 rounds; default per-hull rolling60s limits are routine1 and urgent2, separate. Failures spend their lane; suppressed wakes coalesce in traces. Planning compiles do not consume execution allowances. Missing providers and failures remain visible. Replay consumes recorded programs/decisions without providers.",
    guidance: "set_captain_orders({ships,orders,snapshotId}) is sufficient; validate_draft then seal_draft installs. Orders are verbatim text (1–4000 characters). Prose without a preset defaults to own-hull control within intent. Presets delegate only their named systems and escape/return modes, not unrelated sensing/fire, separation or program rewrites; explicit authority replaces that scope. authority.moduleSystems limits module writes by type, independently of hull systems. situation ships[].captainAuthority shows may/next/action; inspect ship captain-timeline or officers policy for owners, cooldowns and exact authority. Capability loss terminates impossible recovery branches while retaining feasible authorized systems and delivered allied evidence. Options have id,label,chooseWhen and action or change. Wake predicates use delivered receiver-local evidence; text predicates ask Decision1 yes/no. Reviews default15s (5–600). The captain's revise_watch_orders preserves commander text/authority and merges commander entries with precedence. New commander orders supersede pending captain actions. Unchanged orders retain clocks." };
}
function returnPlan(w, S, ship, view, saved) {
  return deps.Safety.returnPlan(view, { own: ship, saved, authority: ship.captain.program.authority,
    validate: flightValidator(w, S, ship, view) });
}
function previewReturnContext(ship, id) {
  const layer = deps.withdrawalLayer(ship, id);
  if (layer) return deps.returnContext(ship, layer);
  const projected = ship.captain?.responseState?.[0]?.monitor?.reactions?.escapeReturn;
  return projected?.responseId === id ? { responseId: id } : undefined;
}
function flightRelease(ship, action) {
  if (!action) return undefined;
  if (action.evasionRestore || action.escapeReturn || action.coverResume)
    return deps.flightResponse(ship, action.id);
  if (action.id === "surface-safety-release" && action.surfaceSafety)
    return deps.flightResponse(ship, "surface-safety");
}
function projectedResume(ship, action, order) {
  if (!action || !order || action.returnFresh || action.flightRecovery) return undefined;
  if (action.ratedReissue) return { flight: { ...order, startedAt: ship.flight.startedAt }, progress: ship.flightProgress };
  const remove = flightRelease(ship, action);
  const lower = remove && (deps.MissionLedger.flightBelow(ship, remove) ||
    (action.id === "surface-safety-release" ? { flight: ship.flight, progress: ship.flightProgress } : undefined));
  if (lower && deps.isDeepStrictEqual(deps.resumeOrder(lower.flight), order)) return lower;
}
function returnStatus(saved, resumed) {
  const { startedAt, ...flight } = resumed?.flight || {};
  return { status: saved.report ? "blocked" : "pending", responseId: saved.ownerId, departedAt: saved.startedAt,
    restores: { flight, startedAt, progress: deps.clone(resumed?.progress ?? null),
      owner: deps.clone(resumed?.owner || { kind: "commander" }), clocks: resumed?.progress ? "saved progress" : "flight start" },
    gates: deps.clone(saved.spec || {}), ...(saved.checkAt !== undefined ? { nextCheckAt: saved.checkAt } : {}),
    timing: { burnEndsAt: saved.burnEndsAt ?? null, forceReturnAt: saved.expiry.at ?? null,
      objectiveReturnBy: saved.spec?.returnBy ?? null, forecastRegainAt: saved.forecastRegainAt ?? null,
      forecastRegainKind: saved.forecastRegainKind ?? null },
    ...(saved.objectiveCost ? { objectiveCost: deps.clone(saved.objectiveCost) } : {}),
    ...(saved.report ? { report: deps.clone(saved.report) } : {}),
    cancelledBy: "any newer sealed flight or removal of this response" };
}
function extractionCost(ship) {
  const x = deps.Orders.objectiveWork(ship).find(x => x.active);
  if (!x) return null;
  return { bodyId: x.bodyId, coupling: deps.round3(x.coupling ?? 0, 1), requiredCoupling: x.requiredCoupling ?? null,
    excavation: deps.round3(x.excavation ?? 0, 1), requiredExcavation: x.requiredExcavation ?? null, ...(x.blockedByOpposing ? { contested: true } : {}) };
}
function flightPermissions(ship, program) {
  const live = (ship.inventory || []).filter(m => m.hp > 0), has = type => live.some(m => m.type === type);
  const modes = program?.authority?.flightModes || [];
  return (program?.responses || []).flatMap(r => {
    const kind = deps.Reflexes.kind(r), c = kind ? r[kind] : null;
    const moves = r.evasion || r.escape || r.cover?.withdrawal || kind === "protectedTerminal" || kind === "launch" || kind === "pickupEscape" ||
      kind === "laneClearance" || kind === "fireQuality" && c.lateral || kind === "payloadDefense" && c.evade || r.orders?.flight;
    if (!moves) return [];
    const mode = r.orders?.flight?.mode || (kind === "launch" ? "strike" : kind === "pickupEscape" ? "escape" :
      r.cover?.withdrawal && !r.escape ? r.cover.withdrawal.mode : "burn");
    const permission = kind === "fireQuality" ? { allowed: true, required: false, source: "authored lateral envelope; active capture held" } :
      deps.Orders.departurePermission(program, r, ship);
    const missing = [...(!has("drive") ? ["live drive"] : []), ...(!modes.includes(mode) ? [`authority.flightModes:${mode}`] : []),
      ...(!permission.allowed ? ["allowFlightChange:true"] : [])];
    return [{ responseId: r.id, when: r.when, needs: mode,
      status: missing.length ? "blocked" : c && kind !== "fireQuality" && c.allowFlightChange !== true ? "disabled-by-params" : "permitted",
      ...(missing.length ? { missing } : {}),
      permissionSource: permission.source,
      allowFlightChange: permission.required ? permission.allowed : "not-required (no live capture hardware)",
      ...(kind === "laneClearance" && has("capture") ? { note: "active capture still holds the lane burn" } : {}),
      ...(r.whileExtracting ? { whileExtracting: r.whileExtracting } : {}) }];
  });
}
function objectiveCost(ship, fleet) {
  const x = deps.Orders.objectiveWork(ship)[0];
  if (!x) return null;
  const others = (fleet || []).filter(s => s.id !== ship.id && s.side === ship.side && s.alive !== false &&
    deps.Orders.objectiveWork(s).some(work => work.bodyId === x.bodyId && work.active && !work.blockedByOpposing))
    .map(s => ({ shipId: s.id, coupling: deps.round3(deps.Orders.objectiveWork(s).find(work => work.bodyId === x.bodyId).coupling ?? 0, 1) }));
  return { bodyId: x.bodyId, couplingLost: deps.round3(x.coupling ?? 0, 1), requiredCoupling: x.requiredCoupling ?? null,
    excavation: deps.round3(x.excavation ?? 0, 1), requiredExcavation: x.requiredExcavation ?? null,
    otherExtractors: others.slice(0, 8), siteWorkContinues: others.length > 0 };
}
function captainControl(w, ship, program, rules) {
  const review = ship.captainReview || {}, withdrawal = deps.withdrawalLayer(ship), evasion = deps.evasionLayer(ship);
  const owner = o => o ? `${o.kind || "commander"}${o.id ? `:${o.id}` : ""}` : "commander";
  const systems = Object.fromEntries(Object.entries(ship.systemOwners || {}).map(([type, fields]) =>
    [type, Object.fromEntries(Object.entries(fields || {}).filter(([, o]) => o && o.kind !== "commander").slice(0, 6).map(([f, o]) => [f, owner(o)]))])
    .filter(([, fields]) => Object.keys(fields).length));
  const modules = (ship.inventory || []).flatMap(m => Object.entries(m.missionOwners || {}).filter(([, o]) => o && o.kind !== "commander")
    .map(([f, o]) => `${m.id}.${f}=${owner(o)}`)).slice(0, 8);
  const permissions = flightPermissions(ship, program);
  const cost = objectiveCost(ship, (w?.ships || []).filter(s => s.side === ship.side));
  const blocked = (ship.captain?.trace?.entries || []).filter(e => ["blocked", "skipped", "suppressed", "suspended"].includes(e.status) &&
    !["trigger-not-fired", "trigger-not-met", "no-new-damage"].includes(e.reason)).slice(-4)
    .map(e => ({ at: e.at, id: e.id, status: e.status, reason: e.reason, ...(e.lastAt !== undefined ? { lastAt: e.lastAt, reviews: e.reviews } : {}) }));
  const pendingRevert = program.responses.filter(r =>
    deps.MissionLedger.responseExpiry(ship, r.id, w)?.kind === "response-recovery").map(r => r.id);
  return {
    owners: { flight: owner(ship.flightOwner), ...(Object.keys(systems).length ? { systems } : {}), ...(modules.length ? { modules } : {}) },
    flightPermissions: permissions,
    authoritySource: program?.authoritySource || "unspecified",
    autonomy: deps.Orders.autonomySummary(ship, program),
    ...(ship.captain?.capabilityRecovery ? { capabilityRecovery: deps.clone(ship.captain.capabilityRecovery) } : {}),
    ...(ship.captain?.topologyAuthority ? { topologyAuthority: deps.clone(ship.captain.topologyAuthority) } : {}),
    triggers: (program?.responses || []).slice(0, 16).map(r => [r.id, r.when, ...(r.shieldBelow !== undefined ? [`<${r.shieldBelow} ${r.shieldBasis || "aggregate"}`] : []),
      ...(r.whileExtracting ? [`whileExtracting:${r.whileExtracting}`] : [])].join(" ")),
    recovery: { ...(withdrawal ? { escapeReturn: returnStatus(withdrawal, deps.belowResponse(ship, withdrawal)) } : {}),
      ...(evasion ? { evasion: { responseId: evasion.ownerId, endsAt: evasion.expiry.at } } : {}),
      ...(pendingRevert.length ? { revertPending: pendingRevert } : {}) },
    clocks: deps.Orders.clocks(ship, w.time, program, review, rules),
    ...(ship.captain?.wakeLedger ? { wakeBudget: ctx.wakeBudget(ship, w.time,
      ship.captain.wakePolicy.windowSeconds, ship.captain.wakePolicy.limits) } : {}),
    ...(ship.captain?.md1Ledger ? { md1Budget: ctx.retainedMd1Budget(ship) } : {}),
    ...(cost ? { objective: cost } : {}),
    ...(blocked.length ? { recentBlocked: blocked } : {}),
    mustSee: permissions.filter(p => p.status === "blocked").map(p => `${p.responseId}: cannot move (missing ${p.missing.join(", ")})`)
      .concat(ship.captain?.capabilityRecovery?.status === "terminated" ?
        [`Capability loss: ${ship.captain.capabilityRecovery.missing.join("/")}; impossible branches terminated; ${ship.captain.capabilityRecovery.recovery}`] : [])
      .concat(withdrawal?.report ? [`return blocked for ${withdrawal.ownerId}: see recovery.escapeReturn.report.suggestion`] : [])
      .concat(Object.entries(review.responses || {}).filter(([, state]) => state.schemaSuspension).slice(0, 4)
        .map(([id, state]) => `${id}: schema-suspended ${state.schemaSuspension.code} (${state.schemaSuspension.issues[0]?.field}); ${state.schemaSuspension.recovery}`))
      .concat(Object.entries(review.responses || {}).filter(([, state]) => state.restorationFailure).slice(0, 4)
        .map(([id, state]) => `${id}: restore-blocked ${state.restorationFailure.issues[0]?.code}; valid standing search retained; inspect CURRENT and retask`)) };
}
function capabilityProgram(program, ship, initial) {
  const has = type => ship.inventory.some(m => m.type === type && m.hp > 0);
  const responses = program.responses.flatMap(source => {
    if (!has("sensor") && source.ranging ||
        !has("shield") && (source.steadyShield || source.cover) ||
        !has("laser") && source.laneClearance ||
        !has("warhead") && (source.launch || source.protectedTerminal) ||
        !has("deceiver") && source.protectedTerminal || source.pickupEscape && (!has("capture") || !has("drive")) ||
        !initial && !has("drive") && (source.evasion || source.laneClearance || source.launch || source.protectedTerminal || source.heatGuard)) return [];
    const r = deps.clone(source);
    if (!initial && !has("drive")) delete r.escape;
    if (r.payloadDefense) {
      if (!initial && !has("drive")) r.payloadDefense.evade = false;
      if (!has("laser")) r.payloadDefense.laser = false;
      if (!has("shield")) r.payloadDefense.shield = false;
      if (!r.payloadDefense.evade && !r.payloadDefense.laser && !r.payloadDefense.shield) return [];
    }
    for (const type of Object.keys(r.orders.systems || {})) if (!has(type)) delete r.orders.systems[type];
    for (const id of Object.keys(r.orders.moduleMissions || {}))
      if (!ship.inventory.some(m => m.id === id && m.hp > 0)) delete r.orders.moduleMissions[id];
    if (!has("laser")) for (const patch of [r.orders.systems?.shield,
      ...Object.entries(r.orders.moduleMissions || {}).filter(([id]) => ship.inventory.some(m => m.id === id && m.type === "shield")).map(([, p]) => p)])
      if (patch?.strategy === "sync-open" && patch.syncSystem === "laser") patch.strategy = "steady";
    if (!initial && !has("drive") && r.orders.flight?.mode !== "coast") delete r.orders.flight;
    for (const key of ["systems", "moduleMissions"]) if (r.orders[key] && !Object.keys(r.orders[key]).length) delete r.orders[key];
    if (!Object.keys(r.orders).length && !deps.Reflexes.kind(r) && !r.cover && !r.escape && !r.evasion) return [];
    return [r];
  });
  return { ...program, responses };
}
function capabilityRecovery(ship, program, at) {
  const missing = ["drive", "sensor", "laser", "shield", "deceiver", "capture", "warhead"].filter(type =>
    (ship.inventory.some(m => m.type === type) || ship.captainReview?.reactions?.types?.[type] > 0 ||
      program.authority.systems.includes(type) ||
      type === "drive" && program.authority.flightModes.some(mode => mode !== "coast") ||
      type === "capture" && program.authority.flightModes.includes("capture") ||
      type === "warhead" && program.authority.flightModes.includes("strike") ||
      ship.captain.capabilityRecovery?.missing.includes(type)) &&
    !ship.inventory.some(m => m.type === type && m.hp > 0));
  if (!missing.length && !ship.captain.capabilityRecovery) return null;
  const previous = ship.captain.capabilityRecovery;
  if (previous?.programRevision === ship.captain.revision && previous.missing.length === missing.length &&
      missing.every((type, i) => type === previous.missing[i])) return null;
  const affected = deps.Orders.liveCoverage(program, ship).unavailable.filter(r => r.kind === "responses").map(r => r.id);
  if (!ship.captain.capabilityRecovery && !affected.length &&
      !missing.some(type => program.authority.systems.includes(type) ||
        type === "drive" && (ship.captain.flightRecovery?.flightRevision === ship.flightRevision &&
          !!ship.captain.flightRecovery || program.authority.flightModes.some(mode => mode !== "coast"))) &&
      !deps.MissionLedger.flightResponse(ship)) return null;
  return { code: missing.length ? "CAPTAIN_CAPABILITY_LOST" : "CAPTAIN_CAPABILITY_RESTORED",
    status: missing.length ? "terminated" : "restored", at, programRevision: ship.captain.revision, missing, affected,
    fallback: "retain-flight-and-feasible-authorized-systems",
    recovery: missing.includes("drive") ? "No powered escape/return is possible. Request an own-hull rendezvous/transfer rescue or retain ballistic flight; preview its public-surface risk." :
      missing.includes("sensor") ? "Own sensing is unavailable; fresh already-delivered allied estimates remain usable. Request acquisition from another hull or rescue." :
      missing.includes("laser") ? "No laser firing is possible. Retain the objective and authorized sensing/shields, or request a feasible rescue." :
      missing.length ? "Retain feasible authorized branches; retask or restore the named hardware. Authored responses remain installed but ordinary admission refuses unavailable writers." :
      "Live capability restored; original prepared branches re-admit on their next qualifying trigger." };
}
function branchText(blocked = []) {
  return blocked.length ? blocked.slice(0, 6).map((b, i) => `alt${b.index ?? i}=${b.reason || b.code || "blocked"}`).join(",") +
    (blocked.length > 6 ? `,+${blocked.length - 6}` : "") : "no-candidate";
}
function costText(cost) {
  if (!cost) return "";
  return ` Cost now: ${cost.couplingLost}/${cost.requiredCoupling ?? "?"} s coupling lost; ` +
    (cost.siteWorkContinues ? `site work continues with ${cost.otherExtractors.map(o => `${o.shipId} (${o.coupling} s coupled)`).join(", ")}.` :
      `no other own extractor is working ${cost.bodyId}: excavation ${cost.excavation}/${cost.requiredExcavation ?? "?"} s pauses.`);
}
function settingWarnings(ship, commanded = {}) {
  if (!ship || ship.alive === false) return [];
  const grouped = [];
  for (const m of (ship.inventory || []).filter(m => m.hp > 0))
    for (const effect of deps.Commands.settingEffects(ship, m, commanded)) {
      const code = effect.owner.kind === "rule" ? "LASER_EVIDENCE_AGE_CAPPED" : "CAPTAIN_SETTING_SHADOWED";
      const group = (commanded.systems?.[m.type]?.groups || ship.systems?.[m.type]?.groups)?.find(g => g.moduleIds?.includes(m.id));
      const scope = group ? `group:${group.id}` : m.mission ? "module" : "hull";
      let entry = grouped.find(g => g.type === m.type && g.scope === scope && deps.isDeepStrictEqual(g.effect, effect));
      if (!entry) {
        entry = { type: m.type, scope, effect, row: { code, blocking: false, shipId: ship.id, system: m.type, ...effect,
          writer: `${scope}/${effect.owner.kind}${effect.owner.id ? ":" + effect.owner.id : ""}`, moduleIds: [] } };
        grouped.push(entry);
      }
      entry.row.moduleIds.push(m.id);
    }
  return grouped.slice(0, 16).map(({ row }, index) => {
    const count = row.moduleIds.length, owner = row.writer;
    const value = v => typeof v === "object" && v !== null ? Array.isArray(v) ? `${v.length}-item list` : "object" : deps.formatScalar(v);
    const program = commanded.captain || ship.captain?.program;
    const next = (program?.responses || []).filter(r => [...deps.Commands.responseScope(r, ship)].some(([field, write]) =>
      [ `${row.system}.${row.field}`, `${row.system}.groups` ].includes(field) && row.moduleIds.some(id => write.moduleIds.has(id)) ||
      row.moduleIds.some(id => field === `moduleMissions.${id}.${row.field}`)));
    const nextTrigger = next.slice(0, 2).map(r => {
      const routes = deps.Commands.responseWriteRoutes(ship, r, commanded).filter(route => row.moduleIds.includes(route.moduleId));
      return { id: r.id, when: r.when,
        ...(routes.length ? { routing: routes[0].status } : {}),
        ...(r.shieldBelow !== undefined ? { below: r.shieldBelow, basis: r.shieldBasis || "aggregate" } : {}),
        ...(r.ranging ? { restoresAfterSeconds: r.ranging.duration } : {}) };
    });
    return { ...row, mustSee: ["rule", "reflex", "preset", "captain-response"].includes(row.owner.kind),
      nextTrigger, omittedNextTriggers: Math.max(0, next.length - nextTrigger.length),
      moduleIds: row.moduleIds.slice(0, 8), ...(count > 8 ? { omittedModuleIds: count - 8 } : {}),
      ...(index === 15 && grouped.size > 16 ? { omittedSettingWarnings: grouped.size - 16 } : {}),
      message: `${ship.id} ${row.authoredScope || "hull"}-authored ${row.system}.${row.field}=${value(row.authored)} is effectively ${value(row.effective)} on ${count} module(s), governed by ${owner}.` +
        (row.owner.kind === "rule" ? " Standard fire requires evidence no older than 8 s; maxEvidenceAge can tighten, not relax, that eligibility gate." : ""),
      recovery: row.owner.kind === "rule" ? "Standard fire limits evidence age to 8 s; maxEvidenceAge can tighten that cap. Refresh ranging, or explicitly choose eliminate and its weaker eligibility gates." :
        `Inspect ship captain-timeline for ${ship.id}: owners, applied/rejected writes and return. Whole-system fields update existing groups; explicit groups and same-command moduleMissions take precedence. Retask or remove the overriding response before sealing.`,
      inspect: { kind: "ship", id: ship.id, facet: "captain-timeline" } };
  });
}
function programWarnings(ship, program, commanded = {}, context = {}) {
  if (!ship || ship.alive === false || !ship.inventory?.some(m => m.hp > 0)) return [];
  const warnings = [], overrides = new Map();
  const rangingRoutes = new Map((program.responses || []).filter(r => r.ranging || r.fireQuality?.actions.includes("range"))
    .map(r => [r.id, deps.Commands.responseWriteRoutes(ship, r, commanded)]));
  const coverage = deps.Orders.liveCoverage(program, ship);
  if (coverage.degraded) warnings.push({ code: "CAPTAIN_COVERAGE_DEGRADED", blocking: false, mustSee: true,
    shipId: ship.id, eligible: coverage.eligible, prepared: coverage.prepared,
    unavailable: coverage.unavailable.slice(0, 4), omitted: Math.max(0, coverage.unavailable.length - 4),
    message: `${ship.id}: ${coverage.eligible}/${coverage.prepared} prepared reflexes eligible on live hardware; ` +
      coverage.unavailable.slice(0, 4).map(r => `${r.id}: ${r.reason}`).join("; ") + ". Authored orders retained.",
    inspect: { kind: "ship", id: ship.id, facet: "effective-captain" },
    recovery: "Explicitly prune ineligible entries, retask with a hardware-compatible preset, or restore hardware. Preview, validate and seal; nothing changes automatically." });
  for (const m of (ship.inventory || []).filter(m => m.hp > 0)) {
    const staged = commanded.systems?.[m.type];
    const stagedGroup = staged?.groups?.find(g => g.moduleIds.includes(m.id));
    if (!commanded.moduleMissions?.[m.id]?.schedule && !staged?.schedule && !stagedGroup?.schedule &&
        ![m.missionOwners?.schedule, ship.systemOwners?.[m.type]?.schedule].some(owner => owner?.kind === "commander")) continue;
    const schedule = deps.Commands.moduleSettings(ship, m, commanded).schedule;
    if (!schedule) continue;
    for (const r of [...(program.responses || []), ...(program.watch?.options || [])]) {
      const orders = r.orders || r.change;
      const hull = orders?.systems?.[m.type];
      const group = Array.isArray(hull?.groups) && hull.groups.find(g => g.moduleIds.includes(m.id));
      const range = rangingRoutes.get(r.id)?.find(row => row.moduleId === m.id && row.field === "sensor.groups")?.proposed;
      const writesSchedule = [hull, group, orders?.moduleMissions?.[m.id], range].some(patch =>
        patch && ["schedule", "strategy", "enabled", "syncSystem"].some(k => Object.hasOwn(patch, k))) ||
        m.type === "shield" && (r.action?.verb === "shield-schedule" || r.payloadDefense?.shield ||
          r.steadyShield && !r.steadyShield.facingOnly);
      if (!writesSchedule) continue;
      const trigger = r.when || r.precondition || r.chooseWhen;
      const source = program.entrySources?.[r.when ? "responses" : "options"]?.[r.id] || (r.when ? "reflex" : "watch-option");
      // One warning per response, listing every module whose commanded schedule it can replace.
      const prior = overrides.get(r.id);
      if (prior) { prior.moduleIds.push(m.id); continue; }
      overrides.set(r.id, { code: "CAPTAIN_SCHEDULE_OVERRIDE", blocking: false, shipId: ship.id, moduleId: m.id, moduleIds: [m.id], responseId: r.id,
        schedule: deps.clone(schedule), trigger, source, label: `${r.id} (${source}) can override the current schedule on`,
        when: `when ${typeof trigger === "string" ? trigger : deps.formatScalar(trigger)}${r.shieldBelow ? ` < ${r.shieldBelow}` : ""}.`,
        recovery: "Remove or edit this response if it should leave the schedule unchanged. Inspect the ship's captain-timeline for the proposed writes." });
    }
  }
  for (const w of overrides.values()) {
    const { label, when, ...row } = w, n = row.moduleIds.length;
    warnings.push({ ...row, moduleIds: row.moduleIds.slice(0, 8), ...(n > 8 ? { omittedModuleIds: n - 8 } : {}),
      message: `${label} ${n > 1 ? `${n} modules (${row.moduleIds.slice(0, 3).join(", ")}${n > 3 ? ", …" : ""})` : row.moduleId} ${when}` });
  }
  const live = (ship.inventory || []).filter(m => m.hp > 0);
  // Effective laser enablement after this command (module mission or hull setting, then the group's patches).
  // Steady shields cannot obstruct deliberately disabled lasers; the warning returns when lasers are re-enabled.
  const liveLasers = live.filter(m => m.type === "laser");
  const laserEnabled = m => {
    const reset = commanded.resetModuleMissions?.includes("laser") || commanded.moduleMissions?.[m.id] === null;
    const mission = { ...(m.mission && !reset ? m.mission : ship.systems?.laser || {}), ...(commanded.systems?.laser || {}),
      ...(commanded.moduleMissions?.[m.id] || {}) };
    return mission.enabled !== false;
  };
  const lasersOn = liveLasers.some(laserEnabled);
  const enablesLasers = orders => orders?.systems?.laser?.enabled === true ||
    liveLasers.some(m => orders?.moduleMissions?.[m.id]?.enabled === true);
  if (liveLasers.length && live.some(m => m.type === "shield"))
    for (const r of program.responses || []) {
      if (!lasersOn && !enablesLasers(r.orders)) continue;
      const orders = r.orders || {}, shieldIds = new Set(live.filter(m => m.type === "shield").map(m => m.id));
      const steady = orders.systems?.shield?.strategy === "steady" ||
        Object.entries(orders.moduleMissions || {}).some(([id, mission]) => shieldIds.has(id) && mission?.strategy === "steady");
      // A pre-response restore unblocks own fire only when the current shield settings are not steady.
      const restores = r.revert && (r.revert.orders?.systems?.shield?.strategy ||
        Object.keys(r.revert.orders?.moduleMissions || {}).some(id => shieldIds.has(id)) ||
        r.revert.restore === "pre-response" && live.filter(m => m.type === "shield")
          .every(m => (m.mission || ship.systems?.shield)?.strategy !== "steady"));
      if (!steady || restores) continue;
      const source = program.entrySources?.responses?.[r.id] || "reflex";
      warnings.push({ code: "CAPTAIN_SHIELD_FIRE_OBSTRUCTION", blocking: false, shipId: ship.id, responseId: r.id, trigger: r.when, source,
        message: `${r.id} (${source}) raises steady shields on ${r.when} and never restores them: steady shields block this hull's own laser pulses where arcs intersect (OWN_SHIELD_FIRE_OBSTRUCTION) until another order changes them.`,
        recovery: r.cover ? "Accept the tradeoff, or use preset:'shield-on-fire' with shieldMode:'auto' (laser-synchronized protection even under fire)." :
          `Use preset:'shield-on-fire', or add revert:{afterSeconds:30,orders:{systems:{shield:{enabled:true,strategy:'sync-open',syncSystem:'laser'}}}} to ${r.id}; sync-open with the laser stays raised except during own pulses.` });
    }
  for (const row of flightPermissions(ship, program).filter(row => row.status === "blocked")) {
    const preset = [].concat(program.preset || []), params = program.presetParameters || {};
    const named = preset.find(name => Object.hasOwn(params[name] || {}, "allowFlightChange") || ["evade-on-fire", "evade-and-shield", "sustained-cover",
      "protected-terminal", "payload-defense", "launch-on-threat", "clear-fire-lane"].includes(name));
    // Re-issue the commander's explicit (non-defaulted) params unchanged, adding only the missing permission.
    const explicit = name => { const p = params[name] || {}, defaults = new Set(p.defaults || []);
      return Object.fromEntries(Object.entries(p.values || {}).filter(([k]) => !defaults.has(k))); };
    const fix = row.missing.includes("allowFlightChange:true") && named ?
      { tool: "set_captain_orders", ships: [ship.id], preset: program.preset,
        params: preset.length > 1 ? { ...Object.fromEntries(preset.map(name => [name, explicit(name)])), [named]: { ...explicit(named), allowFlightChange: true } } :
          { ...explicit(named), allowFlightChange: true }, snapshotId: "<current planning snapshot>" } : null;
    warnings.push({ code: "CAPTAIN_FLIGHT_PERMISSION", blocking: false, mustSee: true, shipId: ship.id, responseId: row.responseId,
      missing: row.missing, needs: row.needs,
      message: `${row.responseId} is installed but cannot move ${ship.id}: missing ${row.missing.join(", ")}. It will record a blocked/skipped decision instead of ${row.needs === "strike" ? "launching" : "departing"}.`,
      ...(fix ? { correctiveCall: fix } : {}),
      recovery: [row.missing.includes("live drive") ? "Regroup an operational drive onto this hull or choose a shield-only preset (hold-site)." : null,
        row.missing.some(m => m.startsWith("authority")) ? `Add '${row.needs}' to authority.flightModes.` : null,
        row.missing.includes("allowFlightChange:true") ? (fix ? "Review correctiveCall (adds allowFlightChange:true, keeps the other params), then validate_draft and seal_draft; nothing is auto-applied." :
          `Set allowFlightChange:true on ${row.responseId} only if departure is intended.`) : null,
        "Or remove the response if no departure is wanted."].filter(Boolean).join(" ") });
  }
  const task = ship.flight?.mode === "sequence" ? ship.flight.legs?.find(f => f.mode === "capture") : ship.flight;
  const capture = live.some(m => m.type === "capture") && (task?.mode === "capture" || ship.extraction?.active ||
    ship.inventory?.some(m => m.hp > 0 && m.type === "capture" && m.mission?.mode === "capture"));
  if (!capture) return warnings;
  const cost = objectiveCost(ship, context.fleet);
  return warnings.concat([...(program.responses || []), ...(program.watch?.options || [])].flatMap(entry => {
    const orders = entry.orders || entry.change, action = entry.action;
    const flight = orders?.flight || entry.cover?.withdrawal;
    const site = task?.bodyId ? ` at ${task.bodyId}` : "";
    if (entry.escape || entry.evasion || entry.cover?.withdrawal || entry.payloadDefense?.evade && entry.payloadDefense.allowFlightChange) {
      const never = entry.whileExtracting === "never", held = never || entry.whileExtracting === "hold";
      return [{ code: held ? "CAPTAIN_CAPTURE_HELD" : "CAPTAIN_ESCAPE_ABANDONS_SITE", blocking: false, shipId: ship.id, responseId: entry.id,
        ...(cost ? { objectiveCost: cost } : {}), ...(held ? { whileExtracting: entry.whileExtracting } : {}),
        ...(returnSpecOf(entry) ? { returnLimits: deps.Orders.returnLimits(returnSpecOf(entry)) } : {}),
        message: never ? `${entry.id} cannot depart while ${ship.id} is actively extracting${site}.` :
          held ? `${entry.id} holds ${ship.id} at its capture site${site} while its own site work is unfinished (whileExtracting:hold: shields raised toward received fire); it departs only once that work is complete or the capture task is gone.` :
          `${entry.id} ${entry.evasion ? `burns ${entry.evasion.direction === "away" ? "away" : "laterally"}${entry.evasion.return === false ? " without returning" : " then resumes"}` :
            entry.escape ? "burns an escape course" : "withdraws"} when it fires: ${ship.id} leaves its capture site${site}; unfinished coupling resets and excavation pauses until it returns.${costText(cost)}`,
        recovery: never ? "Use whileExtracting:'any' only if departure from active extraction is intended." :
          held ? `Remove whileExtracting from ${entry.id} if departure under fire is intended.` :
          `Add whileExtracting:'hold' to ${entry.id} to defend in place while extracting (departs once site work is done), or use preset:'hold-site' on ${ship.id} (laser-synchronized shields on armed hulls, steady otherwise, no flight change, prior shields restored after clearSeconds); keep ${entry.id} only if abandoning the site is intended.` }];
    }
    const breaks = flight && !(flight.mode === "capture" && flight.bodyId === task?.bodyId) ||
      ["evade", "break-off", "abandon-capture", "rendezvous", "rejoin", "screen", "intercept", "tail", "orbit"].includes(action?.verb) ||
      Object.entries(orders?.moduleMissions || {}).some(([id, mission]) =>
        ship.inventory?.find(m => m.id === id)?.type === "capture" && mission?.mode !== "capture");
    return breaks ? [{ code: "CAPTAIN_CAPTURE_INTERRUPTION", blocking: false, shipId: ship.id, responseId: entry.id,
      ...(cost ? { objectiveCost: cost } : {}),
      message: `${entry.id} changes capture navigation or its module task: excavation may pause outside capture geometry and unfinished coupling resets.${costText(cost)}`,
      recovery: "Use a shield-only response or the capture-preserving excavate-under-fire/hold-and-defend preset; keep break-off only when departure is intended." }] : [];
  }));
}
function regroupWarnings(before, after, command) {
  const rows = [];
  for (const op of command.reconfigure || []) {
    if (op.kind !== "dock") continue;
    const nextSource = after.find(s => s.id === op.shipId);
    const source = before.find(s => s.id === op.shipId) ?? nextSource;
    const delayed = nextSource?.docking?.targetId === op.targetId && nextSource.docking.kind !== "rendezvous";
    const projected = delayed ? deps.Commands.projectTopology(after, { reconfigure: [op] }, { assumeDocked: true }) : after;
    const target = projected.find(s => s.id === op.targetId);
    if (!source || !target) continue;
    const moved = new Set((op.moduleIds || source.inventory.map(m => m.id)).filter(id =>
      target.inventory.some(m => m.id === id)));
    if (!moved.size) continue;
    const patch = command.groups?.findLast(g => g.shipIds.includes(target.id));
    const program = patch?.captain || target.captain?.program;
    const fields = ["mode", "orders", "authority", "watch", "responses"].filter(k =>
      source.captain?.program && !deps.isDeepStrictEqual(source.captain.program[k] ?? null, program?.[k] ?? null));
    const original = source.captain?.program;
    const explicit = original && (original.orders !== deps.Orders.defaultOrders || original.responses?.length ||
      original.watch || original.authoritySource === "explicit" || original.mode === "hold");
    if (fields.length && explicit)
      rows.push({ code: "CAPTAIN_REGROUP_SHADOWED", blocking: false, mustSee: true, shipId: target.id,
        sourceShipId: source.id, moduleIds: [...moved], fields,
        applies: delayed ? "on-successful-docking" : "at-boundary",
        owner: { kind: patch?.captain && patch.shipIds.length > 1 ? "group" : "hull", shipId: target.id },
        message: `${source.id} hardware ${delayed ? "will obey" : "obeys"} ${target.id}'s captain ${fields.join("/")}, not its previous hull's explicit program${delayed ? ", if docking completes; its current captain remains active until then" : ""}.`,
        recovery: `Inspect ${target.id} effective-captain; explicitly draft the intended program on the receiver, validate and seal.`,
        inspect: { kind: "ship", id: target.id, facet: "effective-captain" } });
    rows.push(...settingWarnings(target, patch).filter(row => row.moduleIds.some(id => moved.has(id)))
      .map(row => ({ ...row, mustSee: true, regroupedFrom: source.id,
        applies: delayed ? "on-successful-docking" : "at-boundary",
        inspect: { kind: "ship", id: target.id, facet: "effective-captain" } })));
  }
  return rows;
}
function changesFlight(r) {
  return !!(r.orders?.flight || r.evasion || r.escape || r.cover?.withdrawal || r.payloadDefense?.evade ||
    r.launch || r.laneClearance || r.mutualAid || r.protectedTerminal?.allowFlightChange || r.pickupEscape?.allowFlightChange || r.heatGuard || r.fireQuality?.lateral);
}
function payloadEscapePreview(packet, review = {}, live = packet.own) {
  if (packet.own.alive === false || !(packet.own.inventory || []).some(m => m.hp > 0))
    return { status: "hull-unavailable", automaticInstallation: false, install: null };
  const own = packet.own, work = deps.Orders.objectiveWork(own, packet.time), deadline =
    packet.public?.timeLimit ?? packet.public?.rules?.simulatedTimeLimit ?? packet.public?.rules?.timeLimit;
  const remaining = work.map(x => x.remainingWorkSeconds);
  const slack = Number.isFinite(deadline) && remaining.length && remaining.every(Number.isFinite) ?
    deadline - packet.time - Math.max(...remaining) : null;
  const authority = { flightModes: ["burn", "coast", "orbit", "capture", "station", "waypoint", "rendezvous", "sequence"],
    systems: packet.standingOrders?.authority?.systems || [], moduleMissions: true,
    communicate: false, separate: false, amendOrders: false,
    evasion: { maxBurnSeconds: 8, maxPower: 1, maxAwaySeconds: 180, maxCouplingLossSeconds: 0,
      maxObjectiveDelaySeconds: Math.max(0, Math.min(180, slack ?? 180)) } };
  const response = { id: "early-payload-escape", when: "payload-threat",
    description: "On a fresh closing enemy ranged estimate whose uncertainty envelope overlaps the public blast reference, take a budget-admitted escape and return. Possible threat, not payload identification or survival guarantee.",
    orders: {}, payloadDefense: { ...deps.Reflexes.payloadDefaults, band: "any", uncertaintySigma: 3,
      minConfidence: .5, rangeKm: 2000, maxAgeSeconds: 15, minClosingKmS: 5, ttcaSeconds: 120,
      missKm: (packet.public?.rules?.blastRadius ?? 12) + (own.radius || 0),
      laser: false, shield: false, evade: true, allowFlightChange: true, urgentThreatFallback: false,
      power: 1, evadeSeconds: 8, duration: 30, cooldown: 30, maxCount: 2,
      return: { quietSeconds: 10, maxAwaySeconds: 30 } } };
  const proposed = { ...packet, standingOrders: { authority } }, threats = deps.Reflexes.payloadThreats(packet, response.payloadDefense);
  const result = { status: threats.length ? "forecast-pending" : "gate-not-met", at: packet.time, shipId: own.id,
    automaticInstallation: false, response, authority,
    evidenceGate: "Delivered enemy ranged hypothesis (≥2 observations); closing≥5km/s; range≤2000km; CV TCA≤120s; miss≤public blast radius+hull radius+3 additive position/velocity sigma at CPA; original age≤15s. No required band: concealment or weak bands cannot establish payload identity, nor exclude a closing threat. Bearings alone cannot qualify.",
    threats: threats.slice(0, 3).map(t => ({ contactId: t.id, tcaSeconds: t.tcaSeconds, missKm: t.missKm,
      closingKmS: t.closingKmS, positionSigmaAtCPAKm: t.positionSigmaAtCPAKm, envelopeKm: t.envelopeKm,
      evidence: t.evidence })), omittedThreats: Math.max(0, threats.length - 3),
    objectiveSlackSeconds: slack, install: null };
  if (!threats.length) return result;
  try {
    const first = deps.Reflexes.plan(response, proposed, review);
    if (!first.orders?.flight) return { ...result, status: "blocked", reason: first.reason || first.skipped?.[0] || "escape-not-authorized" };
    const plan = deps.Safety.payloadEvasionPlan(proposed, response, { heading: first.orders.flight.heading, own: live });
    const retained = (packet.standingOrders?.responses || []).filter(r => !changesFlight(r));
    const removed = (packet.standingOrders?.responses || []).filter(changesFlight).map(r => r.id);
    const responses = [...retained.filter(r => r.id !== response.id), response];
    result.status = responses.length <= 16 ? "ready-to-draft" : "compose-required";
    Object.assign(result, { burn: plan.burn, forecast: plan.forecast, return: plan.return, returnCheckAt: plan.returnCheckAt,
      objectiveCost: plan.objectiveCost, admission: plan.admission, removedFlightResponses: removed,
      replacesWatch: !!packet.standingOrders?.watch,
      meaning: "Explicit commander draft only. Keeps non-flight responses, replaces optional flight responses/watch with this finite no-model evasion program. Validate and seal normally; installed orders remain unchanged until then." });
    if (responses.length <= 16) {
      const arguments_ = { ships: [own.id], reviewSeconds: 5, authority, responses };
      if (deps.jsonByteLength(arguments_) <= 8000) result.install = { tool: "set_captain_orders", arguments: arguments_ };
      else result.status = "compose-required";
    }
    return result;
  } catch (error) {
    if (!String(error.code || "").startsWith("CAPTAIN_")) throw error;
    return { ...result, status: "blocked", reason: error.bindingReason || error.code,
      ...(error.field ? { field: error.field, actual: error.actual, limit: error.limit } : {}),
      ...(error.blocked ? { candidateFailures: error.blocked } : {}),
      recovery: "Retain current orders. Review coupling/slack and the named limit, or preview a shorter/body-clear route; a missing forecast does not prove escape impossible." };
  }
}
function programIssues(program) {
  if (!deps.object(program)) return [{ path: "", actual: program, message: "A captain program must be an object.",
    recovery: "Use set_captain_orders, which compiles orders and authority for you." }];
  const out = [], add = (path, actual, message, recovery, extra = {}) =>
    out.push({ path, ...(actual !== undefined ? { actual } : {}), ...extra, message, recovery });
  for (const k of Object.keys(program)) if (!["mode", "orders", "briefing", "reviewSeconds", "responses", "authority", "authoritySource", "fallback", "watch", "reactions", "preset", "presetParameters", "entrySources", "compiled", "doctrines", "doctrine", "doctrineDwellSeconds"].includes(k))
    add(k, undefined, `Unknown captain program field ${k}.`, `Remove ${k}.`);
  if (program.entrySources !== undefined && (!deps.object(program.entrySources) ||
      Object.entries(program.entrySources).some(([field, entries]) => !["responses", "options", "wakeWhen"].includes(field) ||
        !deps.object(entries) || Object.keys(entries).length > 16 || Object.entries(entries).some(([id, source]) =>
          !id || id.length > 64 || !["commander/explicit", ...deps.Orders.presets.map(preset => `preset:${preset}`)].includes(source)))))
    add("entrySources", undefined, "entrySources must contain bounded response/option/wake provenance maps.",
      "Retain the entrySources returned by set_captain_orders, or omit it.");
  if (program.authoritySource !== undefined && !["explicit", "preset-scoped", "own-hardware-default", "topology-inherited", "split-default"].includes(program.authoritySource))
    add("authoritySource", program.authoritySource, "Unknown authority provenance.", "Retain the authoritySource returned by the compiler.");
  if (typeof program.orders !== "string" || !program.orders.trim() || program.orders.length > 4000)
    add("orders", typeof program.orders === "string" ? `${program.orders.length} characters` : program.orders ?? null,
      "orders must be text of 1–4000 characters.", "Supply nonblank orders text of at most 4000 characters.");
  if (program.briefing !== undefined && (typeof program.briefing !== "string" || !program.briefing.trim() || program.briefing.length > 1000))
    add("briefing", null, "briefing must be nonblank text of at most 1000 characters.",
      "Use set_captain_orders with a short tactical briefing; it does not require prose compilation.");
  if (program.preset !== undefined && (!deps.Orders.components(program).length ||
      deps.Orders.components(program).some(name => !deps.Orders.presets.includes(name)) ||
      Array.isArray(program.preset) && (program.preset.length > 4 || new Set(program.preset).size !== program.preset.length ||
        program.preset.some(name => !deps.Orders.deterministicPresets.includes(name)))))
    add("preset", program.preset, "Unknown preset.", `Use one of ${deps.Orders.presets.join(", ")} or omit preset.`, { allowed: deps.Orders.presets });
  if (program.mode !== undefined && !["auto", "hold"].includes(program.mode))
    add("mode", program.mode, "Omit mode for active officers, or use 'hold'.", "Use mode:'hold' for commander-only control; reflexes remain.");
  if (!Number.isFinite(program.reviewSeconds) || program.reviewSeconds < .5 || program.reviewSeconds > 600 ||
      Math.abs(program.reviewSeconds * 20 - Math.round(program.reviewSeconds * 20)) > 1e-7)
    add("reviewSeconds", program.reviewSeconds ?? null, "reviewSeconds must be .5–600 in .05 s steps.",
      "Set reviewSeconds, for example 5 or 15.", { min: .5, max: 600 });
  if (!Array.isArray(program.responses) || program.responses.length > 16)
    add("responses", Array.isArray(program.responses) ? `${program.responses.length} entries` : program.responses ?? null,
      "responses must be an array of at most 16 prepared responses.", "Use [] for no prepared responses.");
  if (program.fallback !== undefined && program.fallback !== "continue")
    add("fallback", program.fallback, "fallback must be 'continue' if provided.", "Omit fallback to continue standing orders.");
  out.push(...deps.Reactions.issues(program.reactions));
  const authority = program.authority;
  deps.Doctrine.validate(program);
  if (!deps.object(authority)) add("authority", authority ?? null, "authority must be an object with flightModes and systems arrays.",
    "Supply authority {flightModes:[...],systems:[...]}; use [] to grant none. Presets default to named writers; prose without presets defaults to own-hull control.");
  else {
    for (const k of Object.keys(authority)) if (!["flightModes", "systems", "moduleMissions", "moduleSystems", "amendOrders", "communicate", "separate", "dock", "evasion", "surfaceAvoidance"].includes(k))
      add(`authority.${k}`, undefined, `Unknown authority field ${k}.`, `Remove authority.${k}.`);
    if (authority.evasion !== undefined && deps.Orders.evasionBudgetProblem(authority.evasion))
      add("authority.evasion", authority.evasion, deps.Orders.evasionBudgetProblem(authority.evasion),
        "Supply all five finite evasion limits; inspect officers escape before delegating.");
    for (const k of ["moduleMissions", "amendOrders", "communicate", "separate", "dock", "surfaceAvoidance"]) if (authority[k] !== undefined && typeof authority[k] !== "boolean")
      add(`authority.${k}`, authority[k], `authority.${k} must be true or false.`, `Set authority.${k} to a boolean or omit it.`);
    for (const [field, allowed] of [["flightModes", deps.flightModeNames], ["systems", deps.systems],
      ...(authority.moduleSystems !== undefined ? [["moduleSystems", ["drive", ...deps.systems, "capture", "warhead"]]] : [])]) {
      if (!Array.isArray(authority[field])) add(`authority.${field}`, authority[field] ?? null, `authority.${field} must be an array.`,
        `Use [] to grant no ${field} authority.`, { allowed });
      else authority[field].forEach((v, i) => !allowed.includes(v) && add(`authority.${field}[${i}]`, v,
        `Unknown ${field} entry.`, `Use only: ${allowed.join(", ")}.`, { allowed }));
    }
  }
  if (authority?.evasion && Array.isArray(program.watch?.options))
    program.watch.options.forEach((option, i) => {
      if (option?.change?.flight || deps.object(option?.action) && deps.Orders.actionAuthority(option.action).flightModes.length)
        add(`watch.options[${i}]`, undefined, "Bounded evasion authority cannot admit arbitrary watch navigation.",
          "Use the forecast-admitted prepared payload response, or explicitly delegate different flight authority.");
    });
  const ids = new Set(["continue", "wake-captain", "escalate", "composed-presets"]);
  for (const [i, response] of (Array.isArray(program.responses) ? program.responses : []).entries()) {
    const at = `responses[${i}]`;
    if (!deps.object(response)) { add(at, response, "A response must be an object.", "Use {id,when,description,orders}."); continue; }
    if (authority?.evasion && changesFlight(response) && !response.payloadDefense?.evade && !response.heatGuard && !response.evasion?.budget &&
        !(response.when === "depletion-under-fire" && response.evasion))
      add(`${at}.orders.flight`, undefined, "Bounded evasion authority permits only forecast-admitted bounded, payload or depletion escape and its saved return.",
        "Remove this optional flight response, or delegate a different explicit authority.");
    if (response.evasion?.budget && authority?.evasion &&
        !deps.Orders.subset({ ...authority, evasion: response.evasion.budget }, authority))
      add(`${at}.evasion.budget`, response.evasion.budget, "The response budget exceeds authority.evasion.",
        "Narrow the response ceilings and/or raise its minimum clearance; only the commander may revise delegated limits.");
    for (const k of Object.keys(response)) if (!["id", "when", "minHpLoss", "shieldBelow", "shieldBasis", "secondsToEmpty", "coverageBelow", "pressureSeconds", "contactBand", "strikePolicy", "depletion", "heatAbove", "heatGuard", "mutualAid", "description", "orders", "shieldFacing", "cover", "escape", "evasion", "revert", "rearm", "whileExtracting", ...Object.keys(deps.Reflexes.kinds)].includes(k))
      add(`${at}.${k}`, undefined, `Unknown response field ${k}.`, `Remove ${at}.${k}.`);
    if (response.whileExtracting !== undefined && (!["hold", "depart", "only", "never", "any"].includes(response.whileExtracting) ||
        !(response.escape || ["hold", "depart"].includes(response.whileExtracting) && (response.evasion || response.cover?.withdrawal))))
      add(`${at}.whileExtracting`, response.whileExtracting, "whileExtracting applies to a departing response; 'only' and 'never' restrict escape to active and inactive site work respectively.",
        "Choose a site-work gate for this flight response.", { allowed: ["hold", "depart", "only", "never", "any"] });
    if (response.shieldFacing !== undefined && (!["incoming", "keep"].includes(response.shieldFacing) ||
        !response.orders?.systems?.shield || response.orders.flight || response.evasion || response.escape || response.cover ||
        deps.Reflexes.kind(response) || Object.keys(response.orders.moduleMissions || {}).length))
      add(`${at}.shieldFacing`, response.shieldFacing, "shieldFacing requires a shield-only response with no dynamic flight or module writes.",
        "Use hold-site or shield-on-fire, or omit shieldFacing.");
    if (typeof response.id !== "string" || !/^[a-z][a-z0-9_-]{0,47}$/.test(response.id) || ids.has(response.id))
      add(`${at}.id`, response.id ?? null, ids.has(response.id) ? "Response IDs must be unique and not continue/escalate." :
        "id must be lowercase letters, digits, _ or -, starting with a letter (≤48).", "Choose a distinct id such as damage-jink.");
    else ids.add(response.id);
    if (response.mutualAid || response.when === "friendly-distress") {
      const problem = deps.Orders.mutualAidProblem(response.mutualAid);
      if (problem || response.when !== "friendly-distress" || !deps.object(response.orders) || Object.keys(response.orders).length ||
          Object.keys(response).some(k => !["id", "when", "description", "orders", "mutualAid"].includes(k)))
        add(`${at}.mutualAid`, undefined, problem || "Use friendly-distress with empty orders.", "Use preset:'mutual-aid'.");
      if (!deps.Commands.permittedResponse(authority || {}, "mutualAid"))
        add("authority.dock", authority?.dock, "mutual-aid requires dock, communicate and coast/station recovery authority.", "Delegate dock:true, communicate:true and coast/station flight or remove mutual-aid.");
      if (typeof response.description !== "string" || !response.description.trim() || response.description.length > 1000)
        add(`${at}.description`, undefined, "description must be 1–1000 characters.", "Describe this rescue response briefly.");
      continue;
    }
    if (deps.Reflexes.kind(response)) {
      try { deps.Reflexes.validate(response, at); }
      catch (error) { add(error.field, undefined, error.message, "Use a matching deterministic preset, or correct this response's typed fields."); }
      if (authority?.evasion && response.payloadDefense?.evade) {
        if (deps.Commands.burnExcess(response.payloadDefense, authority.evasion, deps.Commands.payloadBurn))
          add(`${at}.payloadDefense`, undefined, "The configured escape exceeds its finite evasion authority.",
            "Shorten the burn/return gate or explicitly revise the delegated limits.");
      }
    } else if (Object.values(deps.Reflexes.kinds).includes(response.when))
      add(`${at}.when`, response.when, "Dynamic trigger requires its matching response configuration.",
        response.when === "cargo-acquired" ? "Use preset:'escape-on-pickup' or supply pickupEscape." : "Use the matching deterministic preset.");
    if (!deps.events.includes(response.when)) add(`${at}.when`, response.when ?? null, "Unknown response event.",
      `Use one of ${deps.events.join(", ")}.`, { allowed: deps.events });
    if (typeof response.description !== "string" || !response.description.trim() || response.description.length > 1000)
      add(`${at}.description`, typeof response.description === "string" ? `${response.description.length} characters` : response.description ?? null,
        "description must be 1–1000 characters.", "Describe the response briefly.");
    if (response.minHpLoss !== undefined && (response.when !== "damage" || !Number.isFinite(response.minHpLoss) || response.minHpLoss <= 0))
      add(`${at}.minHpLoss`, response.minHpLoss, response.when !== "damage" ? "minHpLoss applies only to when:'damage'." :
        "minHpLoss must be a positive number of hull HP lost since the response last fired.",
        response.when !== "damage" ? "Remove minHpLoss or use when:'damage'." : "Use a positive value such as 1, or omit it.", { min: 0, exclusiveMinimum: true });
    if (response.when === "shield-low" ? !(Number.isFinite(response.shieldBelow) && response.shieldBelow > 0 && response.shieldBelow <= 1) :
        response.shieldBelow !== undefined)
      add(`${at}.shieldBelow`, response.shieldBelow ?? null, response.when !== "shield-low" ? "shieldBelow applies only to when:'shield-low'." :
        "when:'shield-low' requires shieldBelow, the own live shield charge/capacity fraction in (0,1].",
        response.when !== "shield-low" ? "Remove shieldBelow or use when:'shield-low'." : "Set shieldBelow, for example .45.",
        { min: 0, max: 1, exclusiveMinimum: true });
    if (response.when === "coverage-loss" ? !(Number.isFinite(response.coverageBelow) && response.coverageBelow > 0 && response.coverageBelow <= 1) :
        response.coverageBelow !== undefined)
      add(`${at}.coverageBelow`, response.coverageBelow ?? null, response.when !== "coverage-loss" ? "coverageBelow applies only to when:'coverage-loss'." :
        "when:'coverage-loss' requires coverageBelow, the usable protective coverage fraction in (0,1] facing recent received fire.",
        response.when !== "coverage-loss" ? "Remove coverageBelow or use when:'coverage-loss'." : "Set coverageBelow, for example .25.",
        { min: 0, max: 1, exclusiveMinimum: true });
    if (response.pressureSeconds !== undefined && (response.when !== "coverage-loss" || !Number.isFinite(response.pressureSeconds) ||
        response.pressureSeconds < 1 || response.pressureSeconds > 300))
      add(`${at}.pressureSeconds`, response.pressureSeconds, response.when !== "coverage-loss" ? "pressureSeconds applies only to when:'coverage-loss'." :
        "pressureSeconds must be 1–300 s: how recent an own received beam or own HP loss must be to count as pressure.",
        response.when !== "coverage-loss" ? "Remove pressureSeconds or use when:'coverage-loss'." : `Use pressureSeconds:${deps.coveragePressureSeconds} or omit it.`, { min: 1, max: 300 });
    if (response.shieldBasis !== undefined && (response.when !== "shield-low" || !deps.Orders.shieldBases.includes(response.shieldBasis)))
      add(`${at}.shieldBasis`, response.shieldBasis, response.when !== "shield-low" ? "shieldBasis applies only to when:'shield-low'." :
        "shieldBasis must be aggregate (summed bank), weakest (shield facing the latest received bearing, else the weakest module), lowest (most depleted live bank) or facing (combined banks covering the latest received bearing).",
        response.when !== "shield-low" ? "Remove shieldBasis or use when:'shield-low'." : "Use shieldBasis:'lowest', 'weakest' or 'facing', or omit it for aggregate.",
        { allowed: deps.Orders.shieldBases });
    if (response.when === "shield-draining" ? !(Number.isFinite(response.secondsToEmpty) && response.secondsToEmpty > 0 && response.secondsToEmpty <= 600) :
        response.secondsToEmpty !== undefined)
      add(`${at}.secondsToEmpty`, response.secondsToEmpty ?? null, response.when !== "shield-draining" ? "secondsToEmpty applies only to when:'shield-draining'." :
        "when:'shield-draining' requires secondsToEmpty in (0,600]: fire when own shield charge, at its measured drain rate since the previous review, would empty sooner; this is not a recovery forecast.",
        response.when !== "shield-draining" ? "Remove secondsToEmpty or use when:'shield-draining'." : "Set secondsToEmpty, for example 60.",
        { min: 0, max: 600, exclusiveMinimum: true });
    if (response.when === "drive-heat" ? !(Number.isFinite(response.heatAbove) && response.heatAbove >= .1 && response.heatAbove <= 10) :
        response.heatAbove !== undefined)
      add(`${at}.heatAbove`, response.heatAbove ?? null, response.when !== "drive-heat" ? "heatAbove applies only to when:'drive-heat'." :
        "when:'drive-heat' requires heatAbove 0.1–10: own peak live drive heat in minutes of full emergency power.",
        response.when !== "drive-heat" ? "Remove heatAbove or use when:'drive-heat'." : "Use preset:'heat-guard' or set heatAbove:1.", { min: .1, max: 10 });
    if (response.when === "drive-heat" || response.heatGuard !== undefined) {
      const guard = response.heatGuard;
      if (response.when !== "drive-heat" || !deps.object(guard) || Object.keys(guard).some(k => k !== "fallback") || !["none", "coast"].includes(guard.fallback) ||
          Object.keys(response.orders || {}).length || response.evasion || response.escape || response.cover || response.revert || deps.Reflexes.kind(response))
        add(`${at}.heatGuard`, guard ?? null, response.when !== "drive-heat" ? "heatGuard applies only to when:'drive-heat'." :
          "when:'drive-heat' requires heatGuard {fallback:'none'|'coast'} with empty orders and no other dynamic response.",
          "Use preset:'heat-guard' (params heatAbove, fallback).");
    }
    if (response.when === "contact-band" || response.contactBand !== undefined) {
      if (response.when !== "contact-band")
        add(`${at}.contactBand`, undefined, "contactBand applies only to when:'contact-band'.", "Remove contactBand or use when:'contact-band'.");
      else if (!deps.object(response.contactBand))
        add(`${at}.contactBand`, response.contactBand ?? null, "when:'contact-band' requires contactBand {band,minConfidence,maxAgeSeconds,rangeKm?,closing?}.",
          "Set contactBand, for example {band:'warhead',minConfidence:.5,maxAgeSeconds:60,closing:true}.");
      else try { deps.Orders.validateCondition({ ...response.contactBand, type: "contact-band" }, `${at}.contactBand`); }
      catch (error) { add(error.field || `${at}.contactBand`, undefined, error.message, "Use {band,minConfidence,maxAgeSeconds,rangeKm?,closing?}."); }
      if (deps.object(response.contactBand) && Object.hasOwn(response.contactBand, "type"))
        add(`${at}.contactBand.type`, undefined, "contactBand has no type field.", `Remove ${at}.contactBand.type.`);
    }
    try { deps.Orders.validateRearm(response, `${at}.rearm`); }
    catch (error) { add(error.field, undefined, error.message, "Set rearm:{shieldAtLeast:.6,shieldBasis:'aggregate'} or rearm:{cooldownSeconds:30}."); }
    try { deps.Orders.validateStrikePolicy(response, `${at}.strikePolicy`); }
    catch (error) { add(error.field, undefined, error.message, "Use strikePolicy:{binding:'trigger',rebind:'episode',maxFailures:2}; new-contact rebinding is explicit."); }
    if (response.when === "depletion-under-fire" || response.depletion !== undefined) {
      if (response.when !== "depletion-under-fire") add(`${at}.depletion`, undefined, "depletion applies only to depletion-under-fire.", "Remove depletion or use that trigger.");
      else try { deps.Orders.validateDepletion(response.depletion, `${at}.depletion`); }
      catch (error) { add(error.field, undefined, error.message, "Use preset:'depletion-under-fire' with finite params.depletion and delegated flight."); }
    }
    if (response.evasion !== undefined) {
      try { deps.Orders.validateEvasion(response, `${at}.evasion`); }
      catch (error) { add(error.field, undefined, error.message, "Use preset:'evade-on-fire' with params:{power:1,duration:10,cooldown:30,maxCount:3}."); }
      if (!deps.Commands.permittedResponse(authority || {}, "evasion"))
        add("authority.flightModes", authority?.flightModes, "Lateral evasion requires burn authority.", "Add burn to authority.flightModes or remove evasion.");
    }
    if (response.escape !== undefined) {
      if (!deps.Orders.escapeEvents.includes(response.when))
        add(`${at}.escape`, undefined, `escape applies to when: ${deps.Orders.escapeEvents.join(", ")}.`, "Use one of those events or remove escape.");
      else if (response.orders?.flight || response.orders?.separations)
        add(`${at}.orders.flight`, undefined, "An escape response ranks body-clear alternatives by delivered threat separation.", `Remove ${at}.orders.flight; keep systems/moduleMissions.`);
      else try { deps.Orders.validateEscape(response.escape, `${at}.escape`); }
      catch (error) { add(error.field, undefined, error.message, "Use ordered alternatives such as [{from:'bearing:incoming'},{from:'bearing:incoming',offset:1.57},{to:'body:<id>'}]."); }
    }
    if (response.revert !== undefined) {
      const rv = response.revert;
      if (!deps.object(rv) || Object.keys(rv).some(k => !["afterSeconds", "orders", "restore", "quiet", "shieldAtLeast", "shieldBasis"].includes(k)) ||
          !(Number.isFinite(rv.afterSeconds) && rv.afterSeconds >= 1 && rv.afterSeconds <= 600))
        add(`${at}.revert`, undefined, "revert must be {afterSeconds:1–600, orders:{systems?|moduleMissions?|resetModuleMissions?} or restore:'pre-response', optional quiet:'beams'|'damage', shieldAtLeast (0,1], shieldBasis}: once quiet that long, apply the recovery.",
          "Use revert:{afterSeconds:30,restore:'pre-response'} or revert:{afterSeconds:30,orders:{systems:{shield:{enabled:true,strategy:'sync-open',syncSystem:'laser'}}}}.", { min: 1, max: 600 });
      else if ((rv.orders !== undefined) === (rv.restore !== undefined) || rv.restore !== undefined && rv.restore !== "pre-response")
        add(`${at}.revert`, undefined, "revert needs exactly one of orders or restore:'pre-response'.",
          `Set ${at}.revert.restore:'pre-response' to put back what this response changed, or name revert.orders explicitly.`);
      else if (rv.quiet !== undefined && !["beams", "damage"].includes(rv.quiet))
        add(`${at}.revert.quiet`, rv.quiet, "quiet must be beams (no received beam) or damage (no own hardware HP loss).", "Use quiet:'damage' or omit it.", { allowed: ["beams", "damage"] });
      else if (rv.shieldAtLeast !== undefined && !(Number.isFinite(rv.shieldAtLeast) && rv.shieldAtLeast > 0 && rv.shieldAtLeast <= 1) ||
          rv.shieldBasis !== undefined && (!deps.Orders.shieldBases.includes(rv.shieldBasis) || rv.shieldAtLeast === undefined))
        add(`${at}.revert.shieldAtLeast`, rv.shieldAtLeast ?? null, "shieldAtLeast is an own shield reserve fraction in (0,1]; shieldBasis (aggregate|weakest|lowest|facing) applies only with it.",
          "Use shieldAtLeast:.6 with optional shieldBasis:'lowest'.", { min: 0, max: 1, exclusiveMinimum: true, allowed: deps.Orders.shieldBases });
      else if (response.cover !== undefined)
        add(`${at}.revert`, undefined, "sustained-cover responses manage their own cover/withdraw phases.", `Remove ${at}.revert.`);
      else if (rv.restore === "pre-response") {
        if (!deps.object(response.orders?.systems) && !deps.object(response.orders?.moduleMissions) && !response.orders?.resetModuleMissions?.length)
          add(`${at}.revert.restore`, undefined, "restore:'pre-response' restores systems/module settings, but this response changes none.",
            `Remove ${at}.revert or give the response systems/moduleMissions orders.`);
      } else if (!deps.object(rv.orders) || !Object.keys(rv.orders).length || Object.keys(rv.orders).some(k => !["systems", "moduleMissions", "resetModuleMissions"].includes(k)))
        add(`${at}.revert.orders`, undefined, "revert.orders may only restore systems or moduleMissions (not flight).",
          `Set ${at}.revert.orders to systems/moduleMissions settings, e.g. {systems:{shield:{strategy:'sync-open',syncSystem:'laser'}}}.`);
      else try { validateOrders(rv.orders); }
      catch (error) { add(`${at}.revert.orders`, undefined, error.message, "Use only systems or moduleMissions for this ship."); }
    }
    if (deps.object(response.orders) && response.orders.captain !== undefined)
      add(`${at}.orders.captain`, undefined, "Prepared responses cannot install captain programs.", `Remove ${at}.orders.captain.`);
    else if ((response.escape !== undefined || response.evasion !== undefined || response.heatGuard !== undefined || deps.Reflexes.kind(response)) &&
      deps.object(response.orders) && !Object.keys(response.orders).length) {}
    else try {
      if (deps.object(response.orders) && Object.keys(response.orders).every(k => k === "systems") &&
          Object.values(response.orders.systems || {}).every(value => deps.object(value) && !Object.keys(value).length))
        throw new Error("Prepared response has no written field.");
      validateOrders(response.orders);
    }
    catch (error) { add(`${at}.orders`, undefined, error.message,
      error.message === "Prepared response has no written field." ?
        "An empty response does nothing. Write a physical order, e.g. orders:{systems:{shield:{enabled:true,strategy:'steady'}}} with shield authority, or use preset:'shield-on-fire'. For a flight-only reaction use preset:'evade-on-fire' with explicit departure permission." :
        "Use only flight, systems, moduleMissions, messages or separations for this ship; inspect modules by its own hull ID before choosing module IDs."); }
    if (response.when === "sustained-cover" || response.cover !== undefined) {
      const c = response.cover;
      if (response.when !== "sustained-cover" || !deps.object(c) ||
          Object.keys(c).some(k => !["reserveFraction", "reserveSeconds", "clearSeconds", "resume", "return", "shieldBasis", "withdrawal"].includes(k)) ||
          deps.Orders.returnProblem(c.return) || c.return !== undefined && c.resume ||
          c.shieldBasis !== undefined && !deps.Orders.shieldBases.includes(c.shieldBasis) ||
          !(c.reserveFraction > 0 && c.reserveFraction <= 1) ||
          ![c.reserveSeconds, c.clearSeconds].every(n => Number.isFinite(n) && n >= 1 && n <= 600) ||
          typeof c.resume !== "boolean" || response.orders?.flight || response.orders?.separations || response.orders?.messages ||
          Object.keys(response.orders?.moduleMissions || {}).length || !deps.object(c.withdrawal) ||
          !["burn", "waypoint", "orbit"].includes(c.withdrawal.mode) ||
          c.withdrawal.mode === "burn" && (!(c.withdrawal.duration > 0 && c.withdrawal.duration <= 600) || c.withdrawal.power !== 1))
        add(`${at}.cover`, c ?? null, "sustained-cover needs reserveFraction (0,1], reserveSeconds/clearSeconds 1–600, resume boolean, optional shieldBasis aggregate|weakest|lowest|facing, withdrawal (burn/waypoint/orbit) and optional return {quietSeconds?,shieldAtLeast?,shieldBasis?,maxAwaySeconds?} (then resume:false).",
          "Use preset:'sustained-cover' with params:{shieldFraction,shieldBasis?,reserveSeconds,clearSeconds,return?,point? or bodyId?}.");
      else try { validateOrders({ flight: { ...c.withdrawal, ...(c.withdrawal.mode === "burn" ? { heading: 0 } : {}) } }); }
      catch (error) { add(`${at}.cover.withdrawal`, undefined, error.message, "Use a public body orbit, named point waypoint or finite burn."); }
    }
  }
  return out;
}
function responseDiagnostic(d) {
  if (!deps.object(d) || !deps.responseReasons.includes(d.reason)) return null;
  const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 1000 ? n : null;
  const code = c => typeof c === "string" && /^(CAPTAIN_[A-Z_]{1,40}|INVALID_COMMAND)$/.test(c) ? c : undefined;
  return { reason: d.reason, field: typeof d.field === "string" && /^[\w.\[\]-]{1,96}$/.test(d.field) ? d.field : "submit_decision",
    ...(code(d.submitError) ? { submitError: code(d.submitError) } : {}),
    toolCalls: count(d.toolCalls), failedCalls: count(d.failedCalls), submitAttempts: count(d.submitAttempts),
    ...(count(d.rounds) !== null ? { rounds: count(d.rounds), roundLimit: deps.thinkingRules.maxRounds } : {}),
    stagedOrders: Array.isArray(d.stagedOrders) ? d.stagedOrders.filter(k => /^[a-zA-Z]{1,32}$/.test(k)).slice(0, 8) : [] };
}
function validateProgram(program) {
  const issues = programIssues(program);
  if (issues.length)
    throw Object.assign(deps.fail("CAPTAIN_PROGRAM", issues.map(i => `${i.path || "program"}: ${i.message}${i.actual !== undefined ? ` (got ${deps.formatScalar(i.actual)})` : ""}`).join(" ")),
      { field: issues[0].path, issues });
  const authority = program.authority;
  if (program.compiled !== undefined) {
    const { compiled, ...policy } = program;
    if (!deps.object(compiled) || Object.keys(compiled).some(k => !["id", "policyHash"].includes(k)) ||
        !/^[a-f0-9]{64}$/.test(compiled.id || "") || compiled.policyHash !== deps.policyHash(policy) ||
        !program.watch && program.mode !== "hold" && !deterministicProgram(program))
      throw Object.assign(deps.fail("CAPTAIN_PROGRAM", "The planning compilation no longer matches this exact program."),
        { field: "compiled", recovery: "Remove compiled metadata after editing the program, then validate_draft to compile the new version." });
  }
  if (program.watch !== undefined) {
    const watch = program.watch;
    const invalid = (field, message) => { throw Object.assign(deps.fail("CAPTAIN_PROGRAM", message), { field: `watch${field ? "." + field : ""}` }); };
    if (!deps.object(watch) || Object.keys(watch).some(k => !["verbs", "points", "escalations", "decisionSeconds", "options", "wakeWhen",
      "reserveDecisions", "reserveSignals"].includes(k)))
      invalid("", "watch accepts options, wakeWhen, verbs, points, escalations, decisionSeconds, reserveDecisions and reserveSignals.");
    deps.Orders.validateWatch(watch);
    for (const [index, option] of (watch.options || []).entries()) {
      try {
        if (option.doctrine !== undefined) {
          if (!program.doctrines?.some(d => d.id === option.doctrine))
            throw deps.fail("CAPTAIN_AUTHORITY", "Switch only to an installed named doctrine.");
          continue;
        }
        if (option.action) {
          const variant = deps.Commands.actionVariant(option.action);
          if (!variant || !deps.Commands.permittedTemplate(variant, authority))
            throw deps.fail("CAPTAIN_AUTHORITY", "Action template exceeds program authority.");
          continue;
        }
        validateOrders(option.change);
        authorize({ kind: "propose", orders: option.change }, { standingOrders: program,
          intelligence: { friendly: (option.change.messages || []).map(m => ({ id: m.to })) } });
      } catch (error) { invalid(`options[${index}].change`, error.message); }
    }
    for (const [index, wake] of (watch.wakeWhen || []).entries()) if (wake.authority && !deps.Orders.subset(wake.authority, authority))
      invalid(`wakeWhen[${index}].authority`, "Wake authority may only narrow program authority.");
    if (watch.verbs !== undefined && (!Array.isArray(watch.verbs) || watch.verbs.some(v => !deps.watchVerbs.includes(v))))
      invalid("verbs", `watch.verbs must be an array drawn from: ${deps.watchVerbs.join(", ")}.`);
    if (watch.points !== undefined && (!Array.isArray(watch.points) || watch.points.length > 16))
      invalid("points", "watch.points is required and must be an array of at most16 named points. Use [] when no points are needed.");
    const badPoint = (watch.points || []).findIndex(p => !deps.object(p) || typeof p.id !== "string" || !p.id || typeof p.name !== "string" ||
      ![0, 1, 2].includes(p.layer) || ["x", "y", "vx", "vy"].some(k => !Number.isFinite(p[k])));
    if (badPoint !== -1) invalid(`points[${badPoint}]`, "Each watch point needs id, name, layer (0,1,2), and finite x,y,vx,vy.");
    if (new Set((watch.points || []).map(p => p.id)).size !== (watch.points || []).length) invalid("points", "Watch point IDs must be distinct.");
    if (watch.escalations !== undefined && (!Array.isArray(watch.escalations) || watch.escalations.length > 16))
      invalid("escalations", "watch.escalations is required and must be an array of at most16 rules. Use [] when unused.");
    for (const [index, e] of (watch.escalations || []).entries()) {
      if (!deps.object(e) || !deps.escalationEvents.includes(e.when))
        invalid(`escalations[${index}].when`, `Use one exact event name: ${deps.escalationEvents.join(", ")}.`);
      if (typeof e.description !== "string" || !e.description.trim() || e.description.length > 1000)
        invalid(`escalations[${index}].description`, "An escalation requires a description of 1-1000 characters.");
      if (e.minHpLoss !== undefined && (e.when !== "damage" || !Number.isFinite(e.minHpLoss) || e.minHpLoss <= 0))
        invalid(`escalations[${index}].minHpLoss`, "minHpLoss must be positive and is permitted only for the damage event.");
    }
  }
  return program;
}
function validateOrders(orders) {
  if (!deps.object(orders) || !Object.keys(orders).length ||
      Object.keys(orders).some(k => !["flight", "systems", "moduleMissions", "resetModuleMissions", "captain", "messages", "separations", "doctrine", "patternDirectives"].includes(k)) ||
      orders.flight !== undefined && !deps.object(orders.flight) ||
      orders.systems !== undefined && (!deps.object(orders.systems) || Object.keys(orders.systems).some(k =>
        k === "surfaceAvoidance" ? typeof orders.systems[k] !== "boolean" : !deps.systems.includes(k))) ||
      orders.moduleMissions !== undefined && !deps.object(orders.moduleMissions) ||
      orders.resetModuleMissions !== undefined && (!Array.isArray(orders.resetModuleMissions) || !orders.resetModuleMissions.length ||
        orders.resetModuleMissions.some(k => !deps.Commands.permits(undefined, "resetKind", k)) || new Set(orders.resetModuleMissions).size !== orders.resetModuleMissions.length))
    throw deps.fail("CAPTAIN_AUTHORITY", "Captain orders may only patch this ship's flight, systems, module missions or resetModuleMissions:[\"laser\"|\"shield\"].");
  if (orders.flight?.captainFlightLock !== undefined ||
      Array.isArray(orders.flight?.legs) && orders.flight.legs.some(leg => leg?.captainFlightLock !== undefined))
    throw deps.fail("CAPTAIN_AUTHORITY", "Only the commander can install a captain flight lock.");
  if (orders.captain !== undefined) validateProgram(orders.captain);
  if (orders.messages !== undefined && (!Array.isArray(orders.messages) || orders.messages.length > 4 ||
      orders.messages.some(m => !deps.object(m) || Object.keys(m).some(k => !["to", "text"].includes(k)) ||
        typeof m.to !== "string" || typeof m.text !== "string" || !m.text.trim() || m.text.length > 2000)))
    throw deps.fail("CAPTAIN_AUTHORITY", "Messages require a recipient and 1-2000 characters; at most four per decision.");
  if (orders.separations !== undefined) {
    if (!Array.isArray(orders.separations) || orders.separations.length > 4)
      throw deps.fail("CAPTAIN_AUTHORITY", "At most four own-ship separations are allowed per decision.");
    for (const separation of orders.separations) {
      if (!deps.object(separation) || Object.keys(separation).some(k => !["moduleIds", "childId", "name", "orders"].includes(k)) ||
          typeof separation.childId !== "string" || !Array.isArray(separation.moduleIds) ||
          separation.orders && Object.keys(separation.orders).some(k => !["flight", "systems", "moduleMissions", "resetModuleMissions"].includes(k)))
        throw deps.fail("CAPTAIN_AUTHORITY", "Separations need moduleIds, an explicit childId and optional child flight/system/module orders.");
      if (separation.orders) validateOrders(separation.orders);
    }
  }
}
function hasImpactConsent(flight) {
  return flight?.impactBodyId !== undefined || flight?.mode === "sequence" &&
    Array.isArray(flight.legs) && flight.legs.some(leg => leg?.impactBodyId !== undefined);
}
function checkSurfaceAuthority(orders, packet, { savedFlight = false, child = false } = {}) {
  const named = !savedFlight && hasImpactConsent(orders.flight);
  const setting = orders.systems?.surfaceAvoidance;
  if (!named && setting === undefined) return;
  if (named || setting === false && (child || packet.standingOrders.authority.surfaceAvoidance !== true)) {
    const field = named ? "flight.impactBodyId" : "systems.surfaceAvoidance";
    const message = "Only the commander can bind a leg's impact body or grant an own-hull collision-avoidance disable.";
    throw Object.assign(deps.fail("CAPTAIN_AUTHORITY", message), { field, issues: [{ code: "IMPACT_SCOPE_DENIED", path: field,
      shipId: packet.own?.id, message, recovery: "Keep collision avoidance on or ask the commander for explicit authority." }] });
  }
}
function authorize(decision, packet) {
  if (!deps.object(decision) || !["continue", "select", "propose", "escalate"].includes(decision.kind))
    throw deps.fail("CAPTAIN_RESPONSE", "A strategy must return continue, select, propose or escalate.");
  if (Object.keys(decision).some(k => !["kind", "actionId", "orders", "confidence", "reason", "officer"].includes(k)) ||
      decision.reason !== undefined && (typeof decision.reason !== "string" || decision.reason.length > 2000) ||
      decision.officer !== undefined && !["watch", "captain"].includes(decision.officer) ||
      decision.confidence !== undefined && (!Number.isFinite(decision.confidence) || decision.confidence < 0 || decision.confidence > 1))
    throw deps.fail("CAPTAIN_RESPONSE", "Unexpected strategy result fields or invalid confidence.");
  if (decision.kind === "continue" || decision.kind === "escalate") {
    if (decision.actionId !== undefined || decision.orders !== undefined) throw deps.fail("CAPTAIN_RESPONSE", "A non-action cannot carry orders.");
    return null;
  }
  if (decision.kind === "select") {
    if (decision.orders !== undefined) throw deps.fail("CAPTAIN_RESPONSE", "Selected actions cannot replace their authorized orders.");
    const action = packet.actions.find(a => a.id === decision.actionId);
    if (!action) throw deps.fail("CAPTAIN_AUTHORITY", "The selected response is not currently authorized.");
    const flight = action.orders?.flight;
    const hasConsent = hasImpactConsent(flight);
    checkSurfaceAuthority(action.orders, packet, { savedFlight: !!(hasConsent && packet.own && projectedResume(packet.own, action, flight)) });
    checkModuleAuthority(action.orders, packet);
    return deps.clone(action.orders);
  }
  if (decision.actionId !== undefined) throw deps.fail("CAPTAIN_RESPONSE", "A proposed plan cannot also select a prepared action.");
  validateOrders(decision.orders);
  checkSurfaceAuthority(decision.orders, packet);
  if (Object.hasOwn(decision.orders, "patternDirectives")) deps.PatternLinks.assertOffered(packet, decision.orders.patternDirectives);
  const { authority } = packet.standingOrders;
  if (decision.orders.doctrine !== undefined) {
    if (decision.orders.captain !== undefined || !deps.Commands.permits(packet, "installedDoctrine", decision.orders.doctrine))
      throw Object.assign(deps.fail("CAPTAIN_AUTHORITY", "Switch only to a named installed doctrine; do not replace its program in the same order."), { field: "doctrine" });
    const dwell = deps.Commands.doctrineDwellIssue(packet);
    if (dwell) throw Object.assign(deps.fail("CAPTAIN_AUTHORITY", dwell.message),
      { field: "doctrineDwellSeconds", issues: [{ ...dwell, path: "doctrine" }] });
  }
  const flight = decision.orders.flight;
  if (flight) {
    if (authority.evasion) throw Object.assign(deps.fail("CAPTAIN_EVASION_AUTHORITY",
      "Bounded evasion permits a forecast-admitted prepared escape and its saved return. Select that action; ask the commander to replace the route for other flight changes."),
      { field: "authority.evasion" });
    const legs = flight.mode === "sequence" ? flight.legs : [];
    if (!deps.Orders.permits(authority, "flight", flight.mode) ||
        !Array.isArray(legs) || legs.some(leg => !deps.object(leg) || !deps.Orders.permits(authority, "flight", leg.mode)))
      throw deps.fail("CAPTAIN_AUTHORITY", "The proposed flight exceeds the player's navigation authority.");
  }
  if (Object.keys(decision.orders.systems || {}).some(s => s !== "surfaceAvoidance" && !deps.Orders.permits(authority, "system", s)) ||
      decision.orders.messages !== undefined && !deps.Orders.permits(authority, "communicate") ||
      decision.orders.separations !== undefined && !deps.Orders.permits(authority, "separate"))
    throw deps.fail("CAPTAIN_AUTHORITY", "The proposed systems or module task exceeds delegated authority.");
  checkModuleAuthority(decision.orders, packet);
  // A pending compilation is the commander's own request to turn its text into a program.
  if (decision.orders.captain !== undefined && (!authority.amendOrders && !packet.captainTask?.compile ||
      !deps.isDeepStrictEqual(decision.orders.captain.authority, packet.fleetDirective?.program.authority || authority) ||
      decision.orders.captain.orders !== packet.standingOrders.orders ||
      decision.orders.captain.briefing !== packet.fleetDirective?.program.briefing))
    throw deps.fail("CAPTAIN_AUTHORITY", "Captain amendments must preserve commander text, tactical briefing and delegated authority.");
  for (const m of decision.orders.messages || []) if (!packet.intelligence?.friendly.some(s => s.id === m.to))
    throw deps.fail("CAPTAIN_AUTHORITY", "Messages require a friendly address actually received by this ship.");
  for (const child of decision.orders.separations || []) if (child.orders) {
    checkSurfaceAuthority(child.orders, packet, { child: true });
    authorize({ kind: "propose", orders: child.orders }, packet);
  }
  return deps.clone(decision.orders);
}
function checkModuleAuthority(orders, packet) {
  const authority = packet.standingOrders.authority;
  if (!authority.moduleMissions && (Object.keys(orders.moduleMissions || {}).length || orders.resetModuleMissions?.length))
    throw deps.fail("CAPTAIN_AUTHORITY", "Module writes require authority.moduleMissions; retain commander module settings or request that permission.");
  if (packet.own && Object.keys(orders.moduleMissions || {}).some(id =>
      !deps.Orders.permits(authority, "mission", packet.own.inventory?.find(m => m.id === id)?.type)) ||
      (orders.resetModuleMissions || []).some(type => !deps.Commands.permits(authority, "resetKind", type)))
    throw Object.assign(deps.fail("CAPTAIN_AUTHORITY", "Module writes exceed the delegated moduleSystems. Retain commander fields or request explicit permission for that module type."),
      { field: "authority.moduleSystems" });
}
function commandFor(shipId, orders) {
  const { captain, messages, separations, doctrine, patternDirectives, ...patch } = orders;
  return { groups: [{ shipIds: [shipId], ...patch },
    ...(separations || []).filter(s => s.orders).map(s => ({ shipIds: [s.childId], ...deps.clone(s.orders) }))],
    ...(separations ? { reconfigure: separations.map(({ orders: childOrders, ...op }) =>
      ({ kind: "separate", shipId, ...deps.clone(op) })) } : {}) };
}
const deterministicProgram = deps.Orders.deterministicProgram;
function escapeAlternatives(r) {
  if (r.escape) return r.escape.alternatives;
  if (!r.cover) return null;
  return r.cover.withdrawal.mode === "burn" ?
    [0, Math.PI / 2, -Math.PI / 2].map(offset => ({ from: "bearing:incoming", offset, seconds: r.cover.withdrawal.duration })) :
    [{ flight: deps.clone(r.cover.withdrawal) }, ...[0, Math.PI / 2, -Math.PI / 2].map(offset => ({ from: "bearing:incoming", offset }))];
}
function reflexFootprint(ship, response) {
  if (response.fireQuality || response.coldHunter) {
    const c = response.fireQuality || response.coldHunter;
    return { takes: response.fireQuality ? [`only authored actions:${c.actions.join(",")}; modules:${c.moduleIds.join(",")}`,
      ...(c.sensorModuleIds?.length ? [`own sensor modules:${c.sensorModuleIds.join(",")}`] : [])] :
      [`named lasers withheld unless isolated/ranged/closing shot admitted:${c.moduleIds.join(",")}`,
        ...(c.sensorModuleIds?.length ? ["named sensors passive until actual own first fire"] : [])],
      leaves: ["other modules/tasks", "capture/clocks", ...(c.lateral ? [] : ["flight"])],
      lifetime: response.fireQuality ? `${c.duration}s settings or ${c.lateral?.seconds || 0}s lateral burn; restore unchanged fields/prior flight clocks` :
        "guard each review; finite engagement count/cooldown; commander replaces program" };
  }
  if (response.payloadDefense) {
    const c = response.payloadDefense;
    return { takes: [...(c.laser ? [`laser track list (${c.urgentThreatFallback ? "append threats" : "threats first"})`] : []), ...(c.shield ? ["shield facing"] : []),
      ...(c.evade ? [`flight rated burn ≤${c.evadeSeconds}s`] : [])],
      leaves: ["active capture/clocks", "fields other presets write", ...(c.evade ? [] : ["flight"]), "sensors"],
      lifetime: `${c.duration}s hold, extended while threat persists, then restore unchanged fields` };
  }
  if (response.steadyShield) return { takes: [`shield facing (${response.steadyShield.facingOnly ? "enabled banks; posture unchanged" :
    response.steadyShield.posture || "steady"})`], leaves: ["flight/capture/clocks", "sensors", "lasers"],
    lifetime: `${response.steadyShield.duration}s hold, extended while threat persists, then restore unchanged shields` };
  if (response.pickupEscape) return { takes: response.pickupEscape.allowFlightChange ? ["outward escape flight"] : [],
    leaves: ["systems and module settings"], lifetime: "once per own pickup; no automatic return" };
  if (deps.Reflexes.kind(response)) {
    const flight = !!(response.laneClearance || response.launch);
    return { takes: [response.ranging ? "one sensor group heading/width/duty/active" : response.launch ? "flight strike/contact" : "flight rated lateral burn"],
      leaves: [flight ? "systems" : "flight/capture/clocks", ...(response.launch ? ["ordinary fuse/arming rules"] :
        ["active capture (departure refused)", "prior clocks restored unless superseded"])],
      lifetime: response.ranging ? `${response.ranging.duration}s then restore unchanged sensor fields` :
        response.laneClearance ? `at most ${response.laneClearance.maxSeconds}s then resume prior flight/clocks` : "one authorised strike; no automatic arming" };
  }
  const orders = response.orders || {}, live = (ship.inventory || []).filter(m => m.hp > 0);
  const modules = Object.entries(orders.moduleMissions || {}).map(([id, patch]) =>
    `${id}${live.find(m => m.id === id) ? `(${live.find(m => m.id === id).type})` : "(not live)"}.${Object.keys(patch || {}).join("+") || "mission"}`);
  const systems = Object.entries(orders.systems || {}).map(([type, patch]) => `all ${type}.${Object.keys(patch || {}).join("+")}`);
  const flight = !!orders.flight || !!escapeAlternatives(response) || !!response.evasion;
  const systemTypes = new Set(Object.keys(orders.systems || {})), touched = new Set(Object.keys(orders.moduleMissions || {}));
  const patchedTypes = new Set([...systemTypes, ...[...touched].map(id => live.find(m => m.id === id)?.type).filter(Boolean)]);
  const untouched = live.filter(m => m.type !== "drive" && !touched.has(m.id) && !systemTypes.has(m.type)).map(m => m.id);
  return { takes: [...(flight ? [orders.flight ? `flight ${orders.flight.mode}` : "flight (escape)"] : []), ...systems, ...modules],
    leaves: [...(flight ? [] : ["flight"]), ...(flight || patchedTypes.has("capture") ? [] : ["capture"]),
      ...(untouched.length ? [`schedules of ${untouched.slice(0, 8).join(",")}${untouched.length > 8 ? `,+${untouched.length - 8}` : ""}`] : [])],
    lifetime: response.evasion ? `${response.evasion.duration}s ${response.evasion.direction === "away" ? "opening" : "lateral"} burn; ${
      response.evasion.return === false ? "no automatic return" : "restore prior flight/clocks unless superseded"}; shared cooldown ${response.evasion.cooldown}s, maximum ${response.evasion.maxCount} burns per installed program` :
      "fires once on its trigger; the change persists until another order changes it" };
}
function policyView(w, S, ship, program, patch, resolve = true, { evidence, effectivePatch, stagedShip, flightContext } = {}) {
  const projection = stagedShip ? { patch, ship: stagedShip } :
    S.planningProjection(w, { live: ship, patch, effectivePatch, stage: true, flightContext });
  patch = projection.patch;
  const effective = patch && deps.Commands.effectiveCaptainDirective(ship, patch, w.time);
  if (effective?.policyChanged || effective?.briefingStaged) program = effective.program;
  const installedProgram = !effective?.policyChanged && (effective?.briefingStaged || program === ship.captain?.program);
  const classified = deps.Orders.programClass(program, { compilation: installedProgram ? ship.captain?.compilation : undefined, installed: installedProgram,
    conversation: (ship.officerRouting || ctx.routingStatus(ship)).mode === "captain-default" });
  program = deps.executableProgram(program);
  const held = program.mode === "hold";
  const probe = { ...projection.ship,
    captainReview: installedProgram ? ship.captainReview : undefined,
    captain: { ...ship.captain, program, fleetDirective: effective?.directive || ship.captain?.fleetDirective } };
  if (patch?.flight || effective?.policyChanged) {
    delete probe.flightLayers;
    delete probe.captain.responseState;
  }
  const savedFlight = patch?.flight || effective?.policyChanged ? S.continuingGuidance(probe, { includeWork: false }) : deps.Orders.savedReturn(probe);
  const view = evidence || ctx.observation(w, S, probe, null, { at: w.time });
  const live = (ship.inventory || []).filter(m => m.hp > 0), hardware = {};
  for (const m of live) hardware[m.type] = (hardware[m.type] || 0) + 1;
  const packet = { ...view, standingOrders: program };
  const structural = reason => ["CAPTAIN_PROGRAM", "CAPTAIN_AUTHORITY", "unsupported-action", "explicit-hold"].includes(reason);
  const bound = program.watch && !held ? deps.Orders.bindActions(program, packet, orders => authorize({ kind: "propose", orders }, packet), resolve ? undefined : null) :
    { actions: [], omitted: [] };
  const options = (program.watch?.options || []).map(o => {
    const miss = held ? { reason: "explicit-hold" } : bound.omitted.find(x => x.id === o.id);
    return { id: o.id, status: !miss ? "executable-now" : structural(miss.reason) ? "blocked" : "not-now",
      ...(miss ? { reason: miss.reason } : {}),
      gates: [...(o.precondition ? [{ kind: "predicate", condition: deps.clone(o.precondition) }] : []),
        { kind: "prose", text: o.chooseWhen, judgedBy: "Decision1" }] };
  });
  const wakes = (program.watch?.wakeWhen || []).map(x => ({ id: x.id,
    gate: typeof x.condition === "string" ? { kind: "prose", judgedBy: "Decision1 yes/no" } : { kind: "predicate", type: x.condition.type } }));
  const clearFor = flight => {
    const span = (Number.isFinite(flight.duration) ? flight.duration : 0) + deps.escapeCoastSeconds;
    return deps.Safety.flightExposure(view,
      { mode: "admission", flight, own: probe, minHorizon: span }).path ?? deps.Safety.standingPath(view, { own: probe, flight, horizon: span });
  };
  const standingPaths = new Map();
  clearFor.standing = span => {
    if (!standingPaths.has(span)) standingPaths.set(span, deps.Safety.standingPath(view, { own: probe, horizon: span, forecastSurfaceSafety }));
    return standingPaths.get(span);
  };
  const bearings = Array.from({ length: 8 }, (_, k) => deps.round3(-Math.PI + k * Math.PI / 4));
  const readiness = new Map((installedProgram ? ctx.responseState(program, ship.captainReview, ship) : []).map(s => [s.id, s]));
  const returnPreviewCache = new Map();
  const reflexes = (program.responses || []).map(r => {
    const jink = r.evasion || r.protectedTerminal || r.payloadDefense?.evade && r.payloadDefense || r.laneClearance;
    const duration = jink?.evadeSeconds ?? jink?.duration ?? jink?.maxSeconds;
    const alternatives = r.evasion?.direction === "away" ? deps.Orders.openingAlternatives(duration) : jink ? [Math.PI / 2, -Math.PI / 2].map(offset =>
      ({ from: "bearing:incoming", offset, seconds: duration })) : escapeAlternatives(r), state = readiness.get(r.id);
    const row = { id: r.id, when: r.when, readiness: state || { state: "armed", readiness: "armed", status: "staged-not-installed", rearm: deps.Orders.rearmLabel(r) },
      gate: { kind: "predicate", ...Object.fromEntries(["shieldBelow", "secondsToEmpty", "minHpLoss", "shieldBasis", "coverageBelow", "pressureSeconds", "contactBand", "evasion"]
        .filter(k => r[k] !== undefined).map(k => [k, r[k]])) }, footprint: reflexFootprint(ship, r) };
    if (r.fireQuality?.lateral) {
      const candidate = deps.Reflexes.plan(r, packet, probe.captainReview || {}, probe);
      row.fireQualityPreview = { status: candidate.orders?.flight ? "candidate" : "gate-not-met",
        reason: candidate.reason ?? null, envelope: deps.clone(r.fireQuality.lateral),
        restores: deps.Orders.resumeSummary(probe), capture: "held; no departure while capturing",
        basis: "Authored relative propulsive offset, not absolute travel or a survival guarantee; ordinary trigger-time admission rechecks current hardware and public surfaces." };
      if (resolve && candidate.orders?.flight) row.fireQualityPreview.clearance = clearFor(candidate.orders.flight);
    }
    if (r.orders?.flight?.mode === "strike") {
      const target = deps.Orders.strikeTarget(r, packet), orders = deps.Orders.responseOrders(r, packet);
      row.strikePreview = { policy: deps.Orders.strikePolicy(r), authoredContactId: r.orders.flight.contactId ?? null,
        boundContactId: target?.id ?? (r.when === "contact-band" ? null : orders.flight.contactId),
        status: r.when === "contact-band" && !target ? "waiting-qualifying-ranged-track" : "unassessed",
        fallback: "retain-standing-flight", suspension: state?.runtime?.strikeSuspension ?? null,
        basis: "Current receiver-local trigger binding; future contacts are unknown. New-contact rebinding requires explicit policy." };
      if (resolve && row.strikePreview.boundContactId && !row.strikePreview.suspension) {
        try { flightValidator(w, S, probe, packet)(orders.flight); row.strikePreview.status = "forecast-admitted"; }
        catch (error) {
          if (error.code !== "INVALID_COMMAND" && !String(error.code || "").startsWith("CAPTAIN_")) throw error;
          row.strikePreview.status = "forecast-rejected";
          row.strikePreview.reason = error.issues?.[0]?.code || error.code;
        }
      }
    }
    if (r.payloadDefense?.evade && resolve) {
      const candidate = deps.Reflexes.plan(r, packet, probe.captainReview || {}, probe);
      if (r.whileExtracting === "hold" && deps.Orders.objectiveWork(probe).length)
        return { ...row, escape: { status: "held-while-extracting" },
          departurePreview: { return: { status: "held", regainedAt: w.time },
            objectiveCost: { couplingLost: 0, siteWorkContinues: true }, recheckedAtTrigger: true } };
      const triggered = !!candidate.orders?.flight;
      const direction = deps.Orders.bearingInput(packet);
      const heading = candidate.orders?.flight?.heading ??
        (direction.present ? direction.bearing : Math.atan2(probe.vy, probe.vx)) + Math.PI / 2;
      const escape = triggered ? null : { status: "gate-not-met",
        reason: candidate.reason || candidate.skipped?.[0] || "no-delivered-threat" };
      const basis = triggered ? "current delivered ranged threat; same runtime candidate search" :
        "illustrative lateral departure; predicate not met; physical return and authority checked without admitting a threat response";
      try {
        const pending = Object.keys(deps.Orders.returnLimits(r.payloadDefense.return)).length ? previewReturnContext(probe, r.id) : undefined;
        const plan = deps.Safety.payloadEvasionPlan(packet, r, { heading, own: probe,
          requireThreatRelief: triggered,
          validate: flightValidator(w, S, probe, packet),
          pending });
        return { ...row, escape: escape || plan.forecast, departurePreview: { burn: plan.burn, return: plan.return, maneuver: plan.maneuver,
          returnGates: returnSpecOf(r), returnCheckAt: plan.returnCheckAt, returnTiming: plan.returnTiming, objectiveCost: plan.objectiveCost,
          admission: plan.admission || null, recheckedAtTrigger: true, basis,
          ...(!triggered ? { threatRelief: { status: "not-assessed", reason: "predicate-not-met" } } : {}) } };
      } catch (error) {
        if (!String(error.code || "").startsWith("CAPTAIN_")) throw error;
        return { ...row, escape: escape || { status: "blocked", reason: error.bindingReason || error.code },
          departurePreview: { admission: { status: "blocked", field: error.field, actual: error.actual, limit: error.limit },
            return: { ...(error.returnForecast || {}), status: "unavailable", reason: error.bindingReason || error.code,
              regainedAt: error.returnForecast?.regainedAt ?? null },
            ...(error.objectiveCost ? { objectiveCost: error.objectiveCost } : {}),
            basis, recheckedAtTrigger: true,
            recovery: "Review the named objective/away limit or preview another route; missing forecast is not physical impossibility." } };
      }
    }
    if (!alternatives) return row;
    const cost = objectiveCost(probe, w.ships);
    if (r.whileExtracting === "hold" && cost || r.whileExtracting === "never" && extractionCost(probe))
      return { ...row, escape: { status: "held-while-extracting" },
        departurePreview: { whileExtracting: r.whileExtracting, return: { status: "held", regainedAt: w.time },
          objectiveCost: { ...cost, couplingLost: 0, siteWorkContinues: true },
          basis: "Current own unfinished work: this response protects in place; no departure or coupling reset." } };
    const permission = flightPermissions(probe, { ...program, responses: [r] })[0];
    if (permission?.status !== "permitted" && permission)
      return { ...row, escape: { status: "blocked", reason: "flight-not-permitted", permission },
        departurePreview: { permission, ...(cost ? { objectiveCost: cost } : {}),
          basis: "Standing flight retained until the named departure permission is granted; cost describes a prospective departure." } };
    if (!resolve) return { ...row, escape: { status: "rechecked-at-trigger" } };
    if (!live.some(m => m.type === "drive")) return { ...row, escape: { status: "blocked", reason: "no-live-drive" },
      departurePreview: { return: { status: "blocked", reason: "no-live-drive", resumes: deps.Orders.resumeSummary(probe, savedFlight) },
        recheckedAtTrigger: true } };
    const relative = alternatives.some(a => a.from);
    const samples = relative ? bearings : [null], blockedBearings = [], used = new Set(), reasons = new Set();
    for (const bearing of samples) {
      const resolved = deps.Orders.resolveEscape({ alternatives }, view, clearFor, {
        rankOnly: true, ...(bearing === null ? {} : { bearing }), ...(r.evasion ? { lateralOnly: true, power: r.evasion.power } : {}) });
      resolved.blocked.forEach(b => reasons.add(`alt${b.index}:${b.reason}`));
      if (resolved.flight) used.add(resolved.index); else blockedBearings.push(bearing);
    }
    const covered = samples.length - blockedBearings.length;
    let departurePreview;
    if ((jink && r.evasion?.return !== false) || returnSpecOf(r)) {
      const direction = deps.Orders.bearingInput(view);
      const input = direction.present ? direction.bearing : Math.atan2(probe.vy, probe.vx);
      try {
        const hasThreatGeometry = deps.Orders.escapeRank({ mode: "burn", heading: input }, view).basis !== "no-delivered-threat-geometry";
        const first = alternatives[0], saved = savedFlight;
        const continuing = !patch?.flight && r.evasion && deps.evasionLayer(probe, r.id) && probe.flight.mode === "burn";
        const departure = continuing ? { mode: "burn", heading: probe.flight.heading, power: probe.flight.power ?? 1,
          duration: Math.max(.05, saved.endsAt - w.time) } : jink ? { mode: "burn", heading: input +
            (r.evasion?.direction === "away" ? Math.PI : Math.PI / 2), duration, power: jink.power ?? 1 } :
          deps.Orders.resolveEscape({ alternatives }, view, clearFor, { bearing: input }).flight ||
          (!hasThreatGeometry && !first.flight ? { mode: "burn", heading: first.heading ?? input + (first.offset ?? 0),
            duration: first.seconds ?? 60, power: 1 } : null);
        if (!departure || departure.mode !== "burn")
          throw Object.assign(new Error("A goal-gated withdrawal has no fixed endpoint."),
            { code: "CAPTAIN_RETURN_PREVIEW", bindingReason: "withdrawal-endpoint-unavailable" });
        const spec = returnSpecOf(r);
        const pending = Object.keys(deps.Orders.returnLimits(spec)).length ? previewReturnContext(probe, r.id) : undefined;
        const requireThreatRelief = !continuing && deps.Orders.escapeRank(departure, view).basis !== "no-delivered-threat-geometry";
        const key = deps.hashValue({ departure, spec, budget: r.evasion?.budget, pendingResponse: pending?.responseId ?? null });
        let plan = returnPreviewCache.get(key);
        if (!plan) {
          plan = spec ? deps.Safety.withdrawalPlan(packet, departure, spec,
            { own: probe, validate: flightValidator(w, S, probe, view), pending, requireThreatRelief }) : deps.Safety.evasionPlan(view, { own: probe, heading: departure.heading, duration: departure.duration,
            power: departure.power, beamOnly: !!r.protectedTerminal,
            ...(!jink || continuing || r.evasion?.direction === "away" ? { headings: [departure.heading] } : {}),
            requireThreatRelief,
            saved, authority: program.authority, ...(!continuing && r.evasion?.budget ? { budget: r.evasion.budget } : {}),
            validate: flightValidator(w, S, probe, view) });
          returnPreviewCache.set(key, plan);
        }
        departurePreview = { burn: plan.burn, return: plan.return, attempts: plan.returnAttempts, maneuver: plan.maneuver,
          basis: continuing ? "remaining installed evasion; saved return at the existing end epoch" :
            direction.present ? "current delivered bearing" : "illustrative course; no fresh incoming bearing",
          returnGates: spec, ...(plan.returnTiming ? { returnTiming: plan.returnTiming } : {}),
          ...(plan.objectiveCost ? { objectiveCost: plan.objectiveCost } : {}),
          ...(plan.admission ? { admission: plan.admission } : {}),
          ...(continuing ? { threatRelief: { status: "not-reassessed", reason: "already-installed-burn; return-rechecked" } } :
            plan.forecast?.threatRelief ? { threatRelief: plan.forecast.threatRelief } : !requireThreatRelief ? {
            threatRelief: { status: "not-assessed", reason: "awaiting-fresh-delivered-threat-geometry",
              meaning: "Illustrative physical/return forecast only; no escape admitted before the delivered-threat gate passes." } } : {}), recheckedAtTrigger: true };
      } catch (error) {
        if (!String(error.code || "").startsWith("CAPTAIN_")) throw error;
        departurePreview = { return: { status: "unavailable", reason: error.bindingReason || error.code, regainedAt: null,
          recovery: "Preview an outward/tangential flight or shorten the evasion; retain the objective orders until delegation is reviewed." },
          ...(error.detail?.policy === "delivered-escape-benefit-v1" ? { threatRelief: error.detail } : {}),
          ...(error.code === "CAPTAIN_EVASION_BUDGET" ? { admission: { status: "blocked", field: error.field,
            actual: error.actual, limit: error.limit, attemptedReturnDelays: error.attemptedReturnDelays } } : {}) };
      }
    }
    if (cost) departurePreview = { ...departurePreview, whileExtracting: r.whileExtracting || "depart",
      objectiveCost: { ...cost, ...departurePreview?.objectiveCost },
      objectiveRisk: "Outside capture geometry excavation pauses and unfinished coupling restarts; other own extractors keep their independent clocks. Return is conditional on the displayed forecast and gates." };
    return { ...row, ...(departurePreview ? { departurePreview } : {}), escape: { status: covered === samples.length ? "executable-now" : covered ? "partial" : "blocked",
      scope: "public-surface-clearance-only",
      ...(relative ? { incomingBearingsCovered: `${covered}/8`, ...(blockedBearings.length ? { blockedBearings } : {}) } : {}),
      alternativesUsed: [...used].sort(), ...(reasons.size ? { skipped: [...reasons].sort() } : {}),
      basis: "Sampled public-surface clearance (burn + 120 s coast), not threat-benefit or return admission. Runtime rechecks clearance, delivered-threat benefit, authority and return limits." } };
  });
  const compile = installedProgram && ship.captain?.compilation ? ship.captain.compilation.status :
    classified.compile === "compiled" ? "compiled during planning; installs on seal" :
    classified.tier === "hold" ? "none: explicit hold/no-captain" : deterministicProgram(program) ? `none: deterministic ${program.preset ? "preset" : "reflexes"}` :
    classified.compile === "pending-validate" ? "uncompiled prose; installed flight, systems and reflexes act now; validate the planning compile before sealing" : "none";
  const card = deps.Orders.policyCard(program, { ...view, hpLoss: probe.captainReview?.triggers?.hpLoss || 0,
      lastDamageAt: probe.captainReview?.lastDamageAt }, probe.captainReview),
    returnPreviews = reflexes.filter(r => r.departurePreview).map(r => ({ responseId: r.id, ...r.departurePreview }));
  const coordination = Object.values(program.presetParameters || {}).map(p => p.values).find(p => p.preserveWorkerId);
  if (coordination) card.captureCoordination = { keeperId: coordination.preserveWorkerId,
    role: ship.id === coordination.preserveWorkerId ? "hold-unfinished-work" : "departure-permitted-by-own-authority",
    whileExtracting: coordination.whileExtracting,
    basis: "Explicit commander role, evaluated from each hull's own work; no instantaneous peer lookup. Mandatory safety overrides, future attendance and survival remain conditional." };
  if (returnPreviews.length) {
    card.returnPreviews = returnPreviews.slice(0, 2).map(({ responseId, return: forecast, basis, objectiveCost, objectiveRisk, whileExtracting, returnTiming, admission }) =>
      ({ responseId, ...Object.fromEntries(["status", "variant", "evaluatedAt", "objectiveBodyId", "regainedAt", "regainSeconds", "regainStatus", "reason", "resumes"]
        .filter(k => forecast?.[k] !== undefined).map(k => [k, forecast[k]])), basis,
        ...(objectiveCost ? { objectiveCost, objectiveRisk, whileExtracting } : {}),
        ...(returnTiming ? { returnTiming } : {}), ...(admission ? { admission } : {}) }));
    card.returnAssumptions = "Latest forced-return-check forecast; quiet/shield gates may return earlier. Burn end is not objective regain. Unchanged surviving hardware, public bodies and delivered CV estimates only; future contest and combat survival unknown. Full branches: captainPolicy.reflexes in preview/validation result pages.";
    if (returnPreviews.length > 2) card.omittedReturnPreviews = returnPreviews.length - 2;
  }
  const hazards = resolve ? hazardPreview(packet, program, probe.captainReview || {}, probe, S.continuingGuidance(probe)) : null;
  if (hazards && (hazards.lossNow?.impact || !["no-current-mandatory-gate", "outside-surface-layer"].includes(hazards.surface.status)))
    card.hazards = { liveDrives: hazards.movement.liveDrives, surface: hazards.surface.status,
      lossNowImpact: hazards.lossNow?.impact ?? null, full: "captainPolicy.hazards (pages)" };
  return { shipId: ship.id, hardware, tier: classified.tier, compile, card,
    ...(hazards ? { hazards } : {}),
    effective: deps.Commands.effectivePolicy(ship, { program, patch, time: w.time }),
    audit: { kind: "officers", id: ship.id, facet: "schedules" },
    control: captainControl(w, ship, program, S.rulesFor(w)),
    counts: { options: options.length, executableNow: options.filter(o => o.status === "executable-now").length,
      notNow: options.filter(o => o.status === "not-now").length, blocked: options.filter(o => o.status === "blocked").length },
    options, wakes, reflexes,
    ...(program.watch ? { watchReadiness: { executable: options.filter(o => o.status === "executable-now").length,
      reason: options.some(o => o.status === "executable-now") ? "bound options available" :
        options.length ? [...new Set(options.map(o => o.reason || "not-now"))].join(", ") :
          "No watch alternatives authored; only eligible captain wakes can change orders." } } : {}),
    tiers: { reflex: reflexes.length > 0, md1: !held && !!program.watch, captain: !held && (!!program.watch || compile.startsWith("captain")) },
    latency: deps.latency,
    countsDiffer: "Options and reflexes compile from each hull's live hardware (drive: flight/escape; shield; laser: fire; capture: excavation), so hulls differ. not-now rebinds each review from delivered hooks; blocked never runs until edited." };
}
function returnWarnings(policy) {
  return policy.reflexes.filter(r => r.departurePreview?.admission?.status === "blocked" ||
    ["unavailable", "not-established", "blocked"].includes(r.departurePreview?.return?.status) ||
    r.departurePreview?.return?.objectiveBodyId &&
      r.departurePreview.return.regainStatus === "not-established-within-horizon").map(r => ({
    code: "CAPTAIN_RETURN_NOT_ESTABLISHED", shipId: policy.shipId, responseId: r.id, blocking: false, mustSee: true,
    reason: r.departurePreview.return?.reason || (r.departurePreview.return?.regainStatus === "not-established-within-horizon" ?
      "objective-regain-not-established-within-horizon" : "return-forecast-unavailable"),
    ...r.departurePreview.admission,
    forecast: r.departurePreview.return, objectiveCost: r.departurePreview.objectiveCost || null,
    message: `${policy.shipId} ${r.id}: no admitted escape/return branch in this own/public forecast; flight may retain standing orders while independent system writes apply.`,
    recovery: "Inspect captain-timeline; preview a shorter departure/different standing route or revise the named authority/return limit. No selected forecast is not proof every return is impossible.",
    inspect: { kind: "ship", id: policy.shipId, facet: "captain-timeline" },
  }));
}
function validateDoctrines(program, packet, validatePatch) {
  deps.Doctrine.validate(program);
  return (program.doctrines || []).map(definition => {
    const result = deps.Doctrine.run(definition, { ...packet, standingOrders: program }, {}, patch => {
      deps.Doctrine.checkModules(patch,{ ...packet, standingOrders: program });
      if (!Object.keys(patch).length) return;
      authorize({ kind: "propose", orders: patch }, { ...packet, standingOrders: program });
      validatePatch?.(patch);
    });
    if (result.error) {
      const d = result.error;
      throw Object.assign(deps.fail("CAPTAIN_DOCTRINE", d.message), { field: `doctrines.${d.programId}.${d.field}`,
        recovery: d.recovery, issues: [{ ...d, path: `doctrines.${d.programId}.${d.field}` }] });
    }
    return { programId: definition.id, fuel: result.fuel, budget: definition.fuel ?? deps.Doctrine.DEFAULT_FUEL, patch: result.patch };
  });
}
function surfaceEscapeAction(w, S, ship, danger, packet, gate, at) {
  if (S.surfaceWaived?.(w, ship, danger.bodyId, at)) return null;
  const escape = deps.Safety.surfaceEscape({ ...packet, time: at }, { own: ship, bodyId: danger.bodyId,
    heading: danger.heading, closingSpeed: danger.closingSpeed, braking: danger.braking, requiredKm: danger.requiredClearanceKm,
    emergency: true });
  const recovery = gate.recovery || "Inspect flight; preview_draft an outward or tangential leg, validate_draft and seal_draft.";
  if (!escape.flight) {
    const state = ship.captainReview.reactions;
    const protection = deps.MissionLedger.flightResponse(ship, "surface", "surface-safety");
    if (protection) Object.assign(protection, { bodyId: danger.bodyId, acceleration: S.acceleration(ship), nextReviewAt: at + 5 });
    const reason = escape.reason === "standing-flight-is-best-effort" ?
      "No searched escape improves the installed trajectory; its surface-impact forecast remains a best-effort warning." :
      "No complete public-surface escape forecast is available; current flight is not certified safe.";
    if (state.surfaceWarning?.bodyId !== danger.bodyId || state.surfaceWarning.reason !== escape.reason) {
      state.surfaceWarning = { bodyId: danger.bodyId, reason: escape.reason };
      S.record(w, "captain-attention", { side: ship.side, shipId: ship.id, at, time: at, status: "best-effort",
        error: "CAPTAIN_SURFACE_BEST_EFFORT", recovery,
        activity: { source: "surface-safety-reflex", id: "surface-safety", officer: "core", reason,
          trigger: { bodyId: danger.bodyId, forecast: escape.baseline, evaluated: escape.evaluated } } });
    }
    const warning = { status: "best-effort", forecast: escape.baseline.status,
      reason, escape: deps.clone(escape), recovery, at, flightRevision: ship.flightRevision || 0 };
    const active = ship.flightLayers?.order.layers.at(-1);
    if (active) active.recoveryWarning = warning;
    else ship.captain.flightRecovery = warning;
    return null;
  }
  const { flight, ...proof } = escape;
  const reason = gate.reason + (escape.bestEffort ?
    ` Best-effort escape installed: impact still forecast at t=${escape.forecast.impactAt}; ` +
      `the searched candidate improves on the current impact at t=${escape.baseline.impactAt}.` :
    ` A body-clear ${flight.emergencyPower ? "emergency" : "rated"} escape was forecast.`) +
    (flight.emergencyPower ? " Emergency power adds drive heat; forecasts assume no burnout." : "");
  return { id: "surface-safety", description: `Search-rated public-surface escape for ${danger.bodyId}.`,
    trigger: { ...deps.clone(danger), forecast: gate.forecast, ...(gate.overrode ? { overrode: gate.overrode } : {}),
      escape: proof, reason, recovery }, orders: { flight } };
}
function surfaceGate(w, S, ship, danger, view, at) {
  const reactions = ship.captainReview.reactions, revision = ship.flightRevision || 0;
  const pickupAt = ship.captureLegCompletion?.at;
  const flight = ship.flight;
  const legs = flight ? flight.mode === "sequence" ? flight.legs : [flight] : [];
  const overrode = flight && flight.mode !== "coast" ? { flightRevision: revision, mode: flight.mode,
    legs: legs.slice(0, 6).map(l => l.mode), ...(legs.length > 6 ? { omittedLegs: legs.length - 6 } : {}),
    ...(Number.isInteger(ship.flightProgress?.index) ? { legIndex: ship.flightProgress.index } : {}),
    ...(Number.isFinite(flight.startedAt) ? { startedAt: flight.startedAt } : {}) } : null;
  const prior = reactions.surfaceDeferral;
  const captureSensitive = legs.some(leg => leg.mode === "capture") ||
    ship.inventory.some(module => module.captureState?.flight);
  let forecast;
  if (!captureSensitive && prior?.flightRevision === revision && prior.pickupAt === pickupAt && prior.bodyId === danger.bodyId &&
      at - prior.at < deps.SURFACE_FORECAST_REUSE_SECONDS - 1e-8)
    forecast = prior.forecast;
  else {
    const navigationSeconds = ship.captain?.program?.reactions?.navigationSeconds ?? 30;
    const span = Math.min(deps.SURFACE_FORECAST_MAX_SECONDS, Math.max(navigationSeconds, danger.closingSpeed / danger.braking + 10));
    forecast = deps.Safety.surfaceForecast(view,
      { own: ship, horizon: span, requiredKm: +danger.requiredClearanceKm.toFixed(2), bodyId: danger.bodyId });
  }
  if (forecast.status === "waived") return { defer: true, forecast };
  if (forecast.status === "clear") {
    const fresh = !(prior?.flightRevision === revision && prior.pickupAt === pickupAt && prior.bodyId === danger.bodyId);
    reactions.surfaceDeferral = { flightRevision: revision, bodyId: danger.bodyId,
      at: forecast === prior?.forecast ? prior.at : at, forecast, ...(pickupAt !== undefined && { pickupAt }) };
    if (fresh) S.record(w, "captain-surface-deferred", { side: ship.side, shipId: ship.id, bodyId: danger.bodyId, at, time: at,
      status: "deferred", activity: { source: "reflex:surface-safety", id: "surface-safety", officer: "core",
        trigger: { bodyId: danger.bodyId, clearance: danger.clearance, closingSpeed: danger.closingSpeed, forecast },
        reason: `Straight-line surface warning; the standing flight forecast clears ${danger.bodyId} by ` +
          `${forecast.minClearanceKm} km (required ${forecast.requiredKm} km), so the reflex did not override it.` } });
    return { defer: true, forecast };
  }
  delete reactions.surfaceDeferral;
  const why = forecast.status === "impact" ? `the standing flight forecast impacts ${forecast.impactBodyId || danger.bodyId} at t=${forecast.impactAt}` :
    forecast.status === "margin" ? `the standing flight forecast passes ${forecast.minClearanceBodyId} at ${forecast.minClearanceKm} km, inside the required ${forecast.requiredKm} km` :
      `no complete standing-flight forecast (${forecast.reason}), so the straight-line warning governs`;
  return { defer: false, forecast, overrode, reason: `Surface safety ${overrode ? "overrode the standing flight" : "took the helm"}: ${why}.`,
    recovery: "The reflex searches radial/tangential rated and emergency burns, retaining an improving best-effort escape if impact remains. Saved flight resumes only after a clear forecast. To replace it, " +
      "preview_draft an outward or tangential leg that clears the surface and seal it; a plan whose own forecast clears is not overridden." };
}
function forecastSurfaceSafety(w, S, ship, { rollout = false } = {}) {
  if (rollout) {
    const packet = ctx.observation(w, S, ship);
    const { world } = S.planningProjection(packet, { live: ship, world: w });
    return S.rolloutHazard(world, ship.side, { groups: [] }, ship.id);
  }
  if (S.Space.layer(ship) !== 0 || S.acceleration(ship) <= 0) return null;
  ctx.ensure(ship);
  ship.captainReview ||= {};
  ship.captainReview.reactions ||= { active: {} };
  const danger = deps.Reactions.surfaceDangers(w, S, ship, w.time, ship.captainReview.reactions.active)
    .filter(row => !S.surfaceWaived?.(w, ship, row.bodyId, w.time))
    .sort((a, b) => a.clearance / a.closingSpeed - b.clearance / b.closingSpeed)[0];
  if (!danger) return null;
  const packet = ctx.observation(w, S, ship);
  const gate = surfaceGate(w, S, ship, danger, packet, w.time);
  if (gate.defer) return null;
  const action = surfaceEscapeAction(w, S, ship, danger, packet, gate, w.time);
  const flight = ship.flight?.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index || 0] : ship.flight;
  return { at: w.time, bodyId: danger.bodyId, reason: gate.reason, forecast: gate.forecast,
    status: action ? "diversion-predicted" : "best-effort-warning",
    ...(action ? { diversion: action.orders.flight, escape: action.trigger.escape.forecast } : {}),
    objectiveCost: { ...(objectiveCost(ship, w.ships) || {}),
      objectiveBodyId: flight?.bodyId ?? ship.extraction?.bodyId ?? null,
      routeArrival: "unmodified route ETA is not executable after diversion",
      returnAt: null, reason: "Saved route resumes only after a fresh safety check; objective delay is not bounded by this unmodified-path forecast." },
    basis: "Same mandatory runtime stopping envelope, clearance margin and escape search at each forecast integration boundary; own state, public ephemerides and delivered CV evidence only.",
    recovery: gate.recovery };
}
function terrainWarnings(paths) {
  return paths.filter(p => p.mandatorySafety).map(path => ({
    code: "CAPTAIN_TERRAIN_DIVERSION", blocking: false, shipId: path.id,
    predictedTime: path.mandatorySafety.at, forecast: path.mandatorySafety,
    message: `${path.id}: mandatory terrain safety intervenes at t=${path.mandatorySafety.at}; the plotted route's arrival is no longer assured.`,
    recovery: path.mandatorySafety.recovery }));
}
function hazardPreview(packet, program = packet.standingOrders, review = {}, live = packet.own, guidance) {
  if (!program) throw deps.fail("CAPTAIN_HAZARD_PROGRAM", "Supply the current or explicitly drafted captain program for its hazard preview.");
  program = deps.executableProgram(program);
  packet = { ...packet, standingOrders: program };
  const S = deps.SystemCore.activeSystem(), world = deps.Safety.planningWorld(packet, live, guidance), own = world.ships[0];
  own.captain = { program: deps.clone(program) };
  const drives = own.inventory.filter(m => m.hp > 0 && m.type === "drive" && !m.payloadId);
  const movement = { liveDrives: drives.length, acceleration: S.acceleration(own),
    flightModes: program.authority?.flightModes || [],
    authoritySource: program.authoritySource || "unspecified",
    canPropel: drives.length > 0 && S.acceleration(own) > 0,
    requirements: "Prepared departures need surviving propulsion, delegated flight mode and explicit departure permission. Mandatory terrain safety owns its own flight intervention; it cannot propel a driveless hull." };
  let surface = { status: own.layer === 0 ? "no-current-mandatory-gate" : "outside-surface-layer" }, lossNow = null;
  if (own.layer === 0) {
    const predicted = movement.canPropel && forecastSurfaceSafety(world, S, own);
    if (predicted) surface = { ...predicted, owner: "mandatory-core-safety",
      objectiveCost: { ...predicted.objectiveCost, ...deps.Safety.evasionObjectiveCost(packet, { return: null }),
        returnETA: null, awaySeconds: null,
        basis: "Conditional mandatory departure; current own coupling may reset. Its safety-gated return has no bounded regain forecast." } };
    const horizon = Math.min(180, S.RULES.maxFlightHorizon);
    const result = S.preview(world, own.side, { groups: [] }, {
      horizon, mandatorySafety: false, propulsionLoss: { shipId: own.id } });
    const coast = result.paths.find(p => p.id === own.id)?.propulsionLoss;
    if (coast) lossNow = { ...Object.fromEntries(["status", "lossAt", "through", "impact", "escape", "basis", "assumptions"]
      .filter(k => coast[k] !== undefined).map(k => [k, coast[k]])),
      condition: "Zero thrust from this boundary, retaining current mass/radius; this does not predict when hardware fails.",
      ...(movement.canPropel ? {} : { reason: "no-live-drive",
        recovery: "No installed response can create thrust now. A prior body-clear zero-thrust route, surviving propulsion or an earlier authorized maneuver was required; changing permissions alone cannot rescue this hull." }) };
    if (!movement.canPropel && coast?.impact) surface = { status: "unable-to-maneuver", reason: "no-live-drive",
      owner: "mandatory-core-safety", impact: coast.impact, diversion: null,
      objectiveCost: { ...deps.Safety.evasionObjectiveCost(packet, { return: null }), returnETA: null, awaySeconds: null },
      recovery: lossNow.recovery };
  }
  const work = deps.Orders.objectiveWork(own, packet.time), relevant = (program.responses || []).filter(r =>
    r.evasion || r.escape || r.cover || r.protectedTerminal || r.payloadDefense || r.laneClearance || r.orders?.flight);
  const rehearsal = new Map(deps.Reflexes.rehearsal(program, packet, review, deps.Orders).map(r => [r.id, r]));
  const responses = relevant.slice(0, 4).map(r => {
    const tested = rehearsal.get(r.id), candidate = deps.Reflexes.plan(r, packet, review) ||
      { met: tested?.met ?? null, value: tested?.value ?? null, reason: tested?.reason ?? null, orders: r.orders };
    const permission = deps.Orders.departurePermission(program, r, own);
    const held = work.length > 0 && r.whileExtracting === "hold";
    const blocked = held ? "objective-guard-hold" : permission.required && !permission.allowed ? "flight-not-permitted" :
      permission.required && !movement.canPropel ? "no-live-drive" : candidate.reason || null;
    return { responseId: r.id, when: r.when, trigger: candidate.value ?? null,
      met: candidate.met, status: blocked ? "blocked" : candidate.orders?.flight ? "intent-before-runtime-forecast" : "no-current-departure",
      reason: blocked, permission,
      suppressionReasons: [...new Set([held && "objective-guard-hold", permission.required && !permission.allowed && "flight-not-permitted",
        permission.required && !movement.canPropel && "no-live-drive", candidate.reason].filter(Boolean))],
      flight: blocked ? null : candidate.orders?.flight || null,
      whileExtracting: r.whileExtracting || "depart",
      couplingLossSecondsIfDeparting: held ? 0 : work.every(x => Number.isFinite(x.coupling)) ?
        work.reduce((n, x) => n + Math.max(0, x.coupling), 0) : null,
      returnGates: returnSpecOf(r), limits: deps.Orders.returnLimits(returnSpecOf(r)),
      objectiveCost: held ? { awaySeconds: 0, couplingLostSeconds: 0, siteWorkContinues: true } :
        deps.Safety.evasionObjectiveCost(packet, { return: null }),
      basis: "Current receiver-local predicates and authority only. Intent is not an admitted safe route; full departurePreview carries its physical return and objective-budget forecast." };
  });
  return { at: packet.time, horizonSeconds: 180, movement, surface, lossNow, responses,
    omittedResponses: Math.max(0, relevant.length - responses.length),
    basis: "Own state, public ephemerides and delivered evidence only; no future damage, enemy pose or undelivered payload identity." };
}
function returnSpecOf(r) {
  const spec = r && (r.cover?.return || r.escape?.return || r.payloadDefense?.return);
  return spec ? deps.Orders.returnSpec(spec) : null;
}
function driveHeatOf(ship) {
  const drives = (ship.inventory || []).filter(m => m.type === "drive" && m.hp > 0);
  const D = deps.Physical.DRIVE, k = D.hazardCoefficient / (3 * D.heatRate);
  const heats = drives.map(m => Number.isFinite(m.heat) ? m.heat : 0);
  const flight = ship.flight, legs = flight?.mode === "sequence" ? (flight.legs || []).map((leg, i) => leg.emergencyPower === true ? i : -1).filter(i => i >= 0) : null;
  return { peak: heats.reduce((n, h) => Math.max(n, h), 0), hot: heats.filter(h => h > 0).length,
    emergency: flight?.emergencyPower === true || !!legs?.length, legs: legs ?? (flight?.emergencyPower === true ? "flight" : []),
    nextMinuteRisk: 1 - heats.reduce((n, h) => n * Math.exp(-k * ((h + 60 * D.heatRate) ** 3 - h ** 3)), 1) };
}
function withoutEmergency(flight) {
  const strip = f => { const { emergencyPower, ...rest } = f; return rest; };
  const out = strip(deps.clone(flight));
  if (out.mode === "sequence") out.legs = out.legs.map(strip);
  return out;
}
function flightValidator(w, S, ship, packet) {
  let world;
  return (flight, saved) => {
    try {
      world ||= localWorld(w, S, ship, packet);
      if (saved) S.validateMissionContinuation(world, world.ships[0], saved);
      else S.validateCommands(world, ship.side, commandFor(ship.id, { flight }), { assess: false });
    }
    catch (error) {
      if (error.code !== "INVALID_COMMAND") throw error;
      throw Object.assign(new Error(error.message), { code: "CAPTAIN_INVALID_FLIGHT",
        bindingReason: error.issues?.[0]?.code || "INVALID_COMMAND", ...(error.issues ? { issues: error.issues } : {}) });
    }
  };
}
function checkFlightExposure(w, S, ship, mode, order, packet = ctx.observation(w, S, ship, null, { scoped: true }), orders, projectedWorld) {
  return deps.Safety.flightExposure(packet, { mode, own: ship, flight: order.flight, orders,
    restoreFlightState: mode === "continuation" ? order : undefined, validate: flightValidator(w, S, ship, packet),
    projectedWorld });
}
function retiredFlightRecovery(w, S, ship, order, packet = ctx.observation(w, S, ship, null, { scoped: true })) {
  const validate = flightValidator(w, S, ship, packet);
  try { checkFlightExposure(w, S, ship, "continuation", order, packet); }
  catch (error) {
    if (!error.bindingReason) throw error;
    const result = deps.Safety.recovery(packet, { own: ship, validate,
      reason: `Resume blocked: ${error.bindingReason}.` });
    result.state.issues = deps.clone(error.issues);
    return result;
  }
}
function recordFlightRecovery(w, S, ship, recovery, responseId) {
  const { state } = recovery, at = w.time;
  ctx.ensure(ship).flightRecovery = { ...state, at, responseId, flightRevision: ship.flightRevision || 0 };
  S.record(w, "captain-attention", { side: ship.side, shipId: ship.id, time: at, at,
    status: state.status, error: "CAPTAIN_FLIGHT_RECOVERY", recovery: state.recovery,
    activity: { source: "response:return", id: responseId || "flight-recovery", officer: "core",
      reason: state.reason, trigger: { issues: state.issues, forecast: state.forecast } } });
}
function unheld(flight) {
  if (!flight?.hold) return null;
  const { hold, ...rest } = flight;
  return rest;
}
function componentOrders(packet, decision, orders) {
  const action = packet?.actions.find(a => a.id === decision.actionId);
  if (!orders || !action?.components) return [{ actionId: decision.actionId, orders }];
  return action.components.flatMap(id => {
    const part = Object.fromEntries(Object.entries(packet.actions.find(a => a.id === id).orders)
      .filter(([key]) => Object.hasOwn(orders, key)));
    return Object.keys(part).length ? [{ actionId: id, orders: deps.clone(part) }] : [];
  });
}
function applicationOrders(ship, orders, at) {
  let coalesced = false;
  if (deps.Safety.sameTimedFlight(ship, orders.flight, at)) {
    orders = { ...orders }; delete orders.flight;
    coalesced = true;
  }
  if (orders.systems?.shield && Object.hasOwn(orders.systems.shield, "stagger")) {
    const staggered = deps.Commands.expandShieldStagger(ship, orders);
    if (staggered.issues.length) throw Object.assign(new Error(staggered.issues[0].message), { code: "INVALID_COMMAND", issues: staggered.issues });
    orders = staggered.group;
  }
  return { orders, coalesced };
}
function unchangedShieldOrders(ship, orders) {
  if (!ship.alive || Object.keys(orders).some(key => key !== "systems" && key !== "moduleMissions") ||
      Object.keys(orders.systems || {}).some(type => type !== "shield")) return false;
  const hull = orders.systems?.shield, missions = Object.entries(orders.moduleMissions || {});
  const shields = ship.inventory.filter(m => m.type === "shield" && m.hp > 0);
  const same = (current, patch) => !!current && !current.targetId && deps.object(patch) &&
    Object.entries(patch).every(([key, value]) => deps.scalarShieldFields.has(key) && current[key] === value);
  return shields.length > 0 && (!!hull || missions.length > 0) &&
    (!hull || same(ship.systems.shield, hull) && shields.every(m => same(m.mission || ship.systems.shield, hull))) &&
    missions.every(([id, patch]) => {
      const m = shields.find(m => m.id === id);
      return m && same(m.mission || ship.systems.shield, patch);
    });
}
function decisionTools(w, S, ship, packet, { signal } = {}) {
  return {
    validate: async orders => {
      if (signal?.aborted) throw deps.fail("CAPTAIN_TIMEOUT", "Captain tool budget expired.");
      authorize({ kind: "propose", orders }, packet);
      if (orders.patternDirectives)
        deps.PatternLinks.directives(w, S, ship.side, orders.patternDirectives, { captain: true, at: packet.time });
      const projectedWorld = localWorld(w, S, ship, packet);
      S.validateCommands(projectedWorld, ship.side, commandFor(ship.id, orders), { clearance: false });
      const { warnings } = deps.Safety.flightExposure(packet, { mode: "admission", orders, own: ship, geometry: false, projectedWorld });
      return { valid: true, ...(warnings ? { warnings } : {}) };
    },
    preview: async orders => {
      if (signal?.aborted) throw deps.fail("CAPTAIN_TIMEOUT", "Captain tool budget expired.");
      const unchanged = orders && typeof orders === "object" && !Array.isArray(orders) && !Object.keys(orders).length;
      if (!unchanged) authorize({ kind: "propose", orders }, packet);
      const privateWorld = localWorld(w, S, ship, packet);
      try {
        return S.preview(privateWorld, ship.side, unchanged ? { groups: [], continue: [ship.id] } :
          commandFor(ship.id, orders), { horizon: 600 });
      } catch (error) {
        if (error.code !== "INVALID_COMMAND") throw error;
        throw Object.assign(deps.fail("CAPTAIN_INVALID_ORDERS", "The proposed private forecast orders are invalid."),
          Array.isArray(error.issues) ? { issues: deps.clone(error.issues) } : {});
      }
    },
  };
}
function localWorld(w, S, ship, packet, guidance) {
  return S.planningProjection(packet, { live: ship, guidance, world: w, retainPolicy: true }).world;
}
async function draftStandingOrders(staff, request, { timeoutMs = 10000 } = {}) {
  if (!staff || typeof staff.draft !== "function") throw deps.fail("CAPTAIN_CONFIGURATION", "A staff officer needs a draft method.");
  const proposal = await ctx.bounded(signal => staff.draft(deps.immutable(deps.clone(request)), { signal }), timeoutMs);
  validateProgram(proposal);
  return deps.immutable({ requiresPlayerApproval: true, program: deps.clone(proposal) });
}
  return {
    applicationOrders, authorize, branchText, capabilityProgram, capabilityRecovery, captainControl,
    changesFlight, checkFlightExposure, checkModuleAuthority, checkSurfaceAuthority, commandFor,
    componentOrders, costText, decisionTools, deterministicProgram, draftStandingOrders,
    driveHeatOf, escapeAlternatives, extractionCost, flightPermissions, flightRelease,
    flightValidator, forecastSurfaceSafety, hasImpactConsent, hazardPreview, localWorld,
    objectiveCost, payloadEscapePreview, policyView, previewReturnContext, programGuide,
    programIssues, programWarnings, projectedResume, recordFlightRecovery, reflexFootprint,
    regroupWarnings, responseDiagnostic, retiredFlightRecovery, returnPlan, returnSpecOf,
    returnStatus, returnWarnings, settingWarnings, surfaceEscapeAction, surfaceGate,
    terrainWarnings, unchangedShieldOrders, unheld, validateDoctrines, validateOrders,
    validateProgram, withoutEmergency,
  };
}
module.exports = { create };
