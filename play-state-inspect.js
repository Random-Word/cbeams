(function (root, factory) {
  const isNode = typeof module === "object" && module.exports;
  const api = factory(isNode ? require("./wake-rules.js") : root.CbeamsWakeRules,
    isNode ? require("./captain-schema.js") : root.CbeamsCaptainSchema);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsPlayStateInspect = api;
})(typeof globalThis === "object" ? globalThis : this, function (WakeRules, CaptainSchema) {
  "use strict";
  function create(ctx, deps) {
function tacticsGuide(registry, snapshotId) {
    const editor = registry?.has("edit_program") ? "`edit_program`" :
      registry?.has("orders") ? registry.example("open_program_editor", { snapshotId }) : undefined;
    return {
      topic: "tactics", guide: "/strategy-guide.html#skirmish-tactics",
      text: "Optional v21 field notes: adapt or ignore. Escort your extractors, decide which freezes to break, and stage escapes before coupling finishes. Spread passive observers, acquire local range and concentrate fire where it helps the relic race. Read findings for match evidence and recipes for illustrative orders.",
      scope: "Give Dec 9-10 Tournament v3, especially the post-MD-1-fix reruns, the most weight for current play. Dec 2 informs relic priorities; Dec 3-4 and the scripted sweep illustrate combat geometry and failure modes, not current win rates. Current match rules and delivered evidence take precedence.",
      mechanics: {
        rulesVersion: 21, jamCeiling: deps.Spectral.LAW.jamCeiling, maxTaskBands: deps.Spectral.LAW.maxTaskBands,
        objectives: "Two extractions win. At timeout compare relics, then destroyed non-warhead hardware. Both sides share 3,600 s of site work. Eligible opposition freezes unfinished work. Pickup takes 300 s of coupling; a tie won't resolve by waiting. Extra slots add capacity and redundancy, not speed.",
        damage: "Hex-lattice hit geometry favors bow weapons/shields, stern drives, flank sensors and interior capture/warheads. Hit selection samples the transverse shot lane; uniform drive stripping is obsolete. Use off-axis fire to bypass a shield or reach different hardware.",
        sensing: "Cargo-* fixes cue search, not weapons. Check sensorHealth and geometry before using systems.sensor.excludeFromFusion; local search and active echoes stay live. Restore fusion after recovery. Expired pins restore full-circle search width; leaving track mode clears stale targets.",
        ew: "Cloak-vessel/hide-identity can cover up to seven bands for self or a same-layer ally. Displace can bias a bearing by up to ±0.35 rad; project can create passive phantoms. None removes active echo (0.18 cross-section per live module). Verify effective module missions against hull and group settings.",
        flight: "Pickup does not change standing flight. Loaded hulls cannot use gateways. Ballistic and breach solvers stage passes; terminal arming and guidance need local range. An armed warhead needs a live non-allied hull within 12 km. The breach-intercept 10 s spool emits strength-15 drive signatures in both layers.",
        officers: "MD-1 defaults to 10 calls per hull per own turn, 3 protected for configured reserve signals. Tactical options pair hold-fire with weapons-free, use laser-synced shields on laser hulls and keep passive search full-circle. Shield withdrawal estimates use selected banks. Deliberate squadron docks report member-merged and drop old station directives.",
      },
      evidence: {
        tournamentV3: { source: "elo-tournament-2026-12-09", dates: "Dec 9-10, 2026", games: 25,
          originalGames: 16, postMd1FixReruns: 9, models: 8, debriefs: 50, md1Fix: "b0fda90f3",
          rerunOutcomes: "Six reached two extractions in 56-123 min of wall play. The other three extracted cargo and reached t=13,800-21,000 s without finishing.",
          confidence: "Best live evidence here for current decisions. Repeated matchups do not isolate balance or the effects of a fix." },
        tournament: { source: "elo-tournament-2026-12-02", games: 16, models: 8, debriefs: 32,
          confidence: "Historical evidence for relic priority, clock and coverage. Its zero dart kills and drive-stripping outcomes predate spatial damage, new salvos and EW." },
        salvoSweep: { source: "salvo-scaling-sweep (c7826f0d8)", primaryDuels: 162, extraDuels: 54,
          confidence: "Scripted trials against 21-70 point laser defenders. Repeatable in the tested fixtures; not a live win-rate estimate." },
        liveTrials: { source: "Dec 3-4 missile mirrors and EW Skirmish v3", games: 5, debriefs: 10,
          confidence: "Direct examples of geometry, timing and order failures; small sample and no isolated balance comparison." },
      },
      findings: [
        { source: "Tournament v3", lesson: "Break a freeze to score; keep it to deny", observation: "A 1-0 leader won at timeout by freezing both remaining digs. After one withdrawal, the rival cut remaining work from 2,709 s to 1,022 s.",
          application: "Try single-slot extractors at 2-3 sites with close escorts. If you need a frozen site, bring armed support or pivot early. Leaving a near-complete dig hands its progress to the rival. Preserve live coupling. A completed empty search on a public site means the relic is gone; retask." },
        { source: "Tournament v3", lesson: "Plan for pickup through scoring", observation: "Carriers that loaded first did not always score first.",
          application: "Stage a star-radial escape or departure watch before coupling ends. Preview carrier and follower clearance; confirm departure after pickup. Keep spare drives or a coupled zero-offset donor after emergency burns. Deny pickup or intercept ahead; a 500-600 s lead near the 600 km/s cap is hard to close." },
        { source: "Tournament v3", lesson: "Separate observers; mass armed escorts", observation: "Carriers died when escorts bound for the same site were out of range or behind terrain.",
          application: "Split probes early for cross-fix baselines. Cue active range at the observing hull. Mass lasers with synced shields or off-axis jammers against escorted freezers. Withhold squadron focus-fire until shooters have fresh, tight local range." },
        { source: "Tournament v3", lesson: "Delegate first and protect the planning bank", observation: "Some hulls lost propulsion before a commander could intervene.",
          application: "Install JS reflexes, with hold-site or whileExtracting:\"hold\" on diggers. Give MD-1 separate axes for compatible options and reserve calls for critical signals. Leave Luna for exceptions. Give Layer 2 reserves jobs and review triggers. Use the three mid-window wakes for plan changes; continue unchanged hulls." },
        { source: "Dec 2 Tournament v2", lesson: "A relic lead beats a hardware lead", observation: "Astra went 4-0 despite trailing 141-168 in destroyed points. In r2-g1 it won 2-1 in relics while trailing 0-42 on hardware.",
          application: "Judge a fleet by its scoring and denial paths; hardware decides only when extractions tie at timeout." },
        { source: "Dec 3-4 scripted salvo sweep", lesson: "Salvo screening paid in these fixtures", observation: "Breach-fit (shielded lead, two darts, three off-angle probes, jammer) killed 3/3 per tier in the primary T1-T8 sweep, trading 3-9 for 17-37 points. Extras gave 2/3 to 3/3 through T6 but 0/3 against the T7 55-point multi-ship screen.",
          application: "Coast killed 3/3 at T1-T2 and 2-3/3 against holding T3-T7, but 0/3 against evasive T6-T8. Slow or unjammed coast each scored 0/3 at T2. Fit support for the defender you expect." },
        { source: "Dec 3-4 live trials", lesson: "Keep terminal range or recover", observation: "In the missile mirrors, 117-228 km sigma or orbit reversals defeated timed passes with a 12 km blast. Coupling-window attacks killed b-3 in the first mirror and b-1/b-2 in rematch 3.",
          application: "Keep fresh range at each dart through terminal approach. Try slow or coupling windows and gateway emergences; recover a bad pass rather than launching on stale evidence." },
      ],
      usage: [
        ...(registry ? registry.has("orders") ? [
          "Substitute OWN_* hull IDs, PUBLIC_BODY and a receiver-delivered DELIVERED_TARGET. These examples stage changes for review; address other hulls before sealing.",
        ] : [] : ["Each snippet is a command fragment for planning: substitute OWN_* hull IDs, PUBLIC_BODY and a receiver-delivered DELIVERED_TARGET. Add explicit continue/hold acknowledgements for other hulls; edit, validate and preview before sealing."]),
        "Angles are map-frame radians, offsets/ranges km, times seconds. Headings, durations and offsets are illustrative, not the measured harness trajectory; fit them to delivered evidence and public terrain.",
        "Keep other orders unless changing them: system-only patches preserve flight clocks. Laser/strike intent needs fresh ranged evidence at the acting hull: active echo or a qualified receiver-local passive cross-fix. Original rays relay without refreshing age; derived cross-fixes are not relayed. A public body is not an enemy lock.",
      ],
      recipes: [
        { id: "payload", name: "Cold payload approach", status: "Mechanics verified; this illustrative recipe has no measured win rate.",
          hardware: "2 drives + warhead + deceiver, with support supplying active range or qualified local passive cross-fixes.",
          notes: "Preview boost/correction, then coast under tracked concealment; active echoes remain. The 200 km coast gate waits on stale evidence and stops later legs on timeout. Warheads are inert outside strike. Terminal arming needs fresh delivered range within armRange (default 100 km, allowed 12-2000); immediate arms after 0.5 s. An estimated closest approach can request detonation but does not confirm a hit: the physical gate needs a live non-allied hull within 12 km. Blast bypasses shields and can hit allies.",
          command: { groups: [{ shipIds: ["OWN_PAYLOAD"],
            flight: { mode: "sequence", legs: [
              { mode: "burn", heading: 0, power: 1, duration: 20 },
              { mode: "coast", until: { contactId: "DELIVERED_TARGET", range: 200, maxAgeSeconds: 60 }, timeout: 180 },
              { mode: "strike", contactId: "DELIVERED_TARGET", horizon: 60, timeout: 60, emergencyPower: true },
            ] },
            systems: { deceiver: { effect: "conceal", mode: "track", targetId: "DELIVERED_TARGET",
              width: 0.7853981633974483, signalTargetId: "self", concealBands: ["drive", "warhead", "deceiver"] } },
          }] } },
        { id: "jammer", name: "Off-angle tracked jammer", status: "The sweep tested jammer support; this station recipe is illustrative.",
          hardware: "Separate drives + deceivers, not the payload or its ranging probe.",
          notes: "Place off the payload bearing as seen by the defender. Track a contact delivered to the jammer. Narrow transmission raises in-arc jam; narrow receiving beams reject off-axis jam but retain sidelobe noise. If the defender cues the jammer, the payload may sit outside that beam. The sweep did not isolate cue diversion. Preview body clearance.",
          command: { groups: [{ shipIds: ["OWN_JAMMER"],
            flight: { mode: "station", bodyId: "PUBLIC_BODY", offset: { x: 0, y: 3000 } },
            systems: { deceiver: { effect: "jam", mode: "track", targetId: "DELIVERED_TARGET", width: 0.7853981633974483 } },
          }] } },
        { id: "picket", name: "Forward picket", status: "Order mechanics verified; tactical effectiveness is a hypothesis.",
          hardware: "Light drives/sensor/laser hull; optional conceal deceiver.",
          notes: "Station on a friendly or replace shipId with bodyId. This example assumes threats toward map +x: reverse the passive sensor toward -x, conceal toward +x. There is no independent hull-attitude order. Use active range or build a qualified local cross-fix from delivered passive rays; auto priority time-to-impact favors incoming threats but has no small-target-only filter. Station corrections and enabled lasers still emit; cold posture is not invisibility.",
          command: { groups: [{ shipIds: ["OWN_PICKET"],
            flight: { mode: "station", shipId: "OWN_LEAD", offset: { x: 3000, y: 0 }, positionTolerance: 25 },
            systems: { sensor: { mode: "fixed", active: false, heading: 3.141592653589793, width: 0.7853981633974483 },
              deceiver: { effect: "conceal", mode: "fixed", heading: 0, width: 0.7853981633974483,
                signalTargetId: "self", concealBands: ["drive", "laser", "deceiver"] },
              laser: { enabled: true, mode: "auto", priority: "time-to-impact" } },
          }] } },
        { id: "probe", name: "Off-angle passive probes", status: "Illustrative geometry; v21 trials support separated observers, not this exact fit.",
          hardware: "Two separated light drives + sensor hulls, or one probe plus another passive receiver.",
          notes: "The north probe looks south; the west probe looks east. Seek non-parallel bearings on the same source within the 8 s fit window. Check local association, covariance and age before guidance or fire. Original rays relay without renewing age; derived fits stay local. Check sensorHealth and changing geometry before excluding a conflicting receiver; restore fusion after recovery.",
          command: { groups: [{ shipIds: ["OWN_PROBE"],
            flight: { mode: "station", bodyId: "PUBLIC_BODY", offset: { x: 0, y: 20000 } },
            systems: { sensor: { mode: "fixed", active: false, heading: -1.5707963267948966, width: 0.7853981633974483,
              schedule: { period: 2, duty: 1, phase: 0 } } },
          }, { shipIds: ["OWN_PROBE_WEST"],
            flight: { mode: "station", bodyId: "PUBLIC_BODY", offset: { x: -20000, y: 0 } },
            systems: { sensor: { mode: "fixed", active: false, heading: 0, width: 0.7853981633974483,
              schedule: { period: 2, duty: 1, phase: 0 } } },
          }] } },
        { id: "hunter", name: "Stealthy hunter", status: "Order mechanics verified; tactical effectiveness is a hypothesis.",
          hardware: "Drives + laser + deceiver, supported by delivered ranged tracks.",
          notes: "Approach a delivered ranged contact, including a qualified local passive-cross-fix ID, with least-time intercept; track it with lasers and concealment. This completes at the requested weapon-range staging point, not at a warhead pass. A cross-fix still needs fresh, unambiguous geometry and weapon uncertainty gates. Conceal protects only chosen bands toward its cone; burns, shooting and uncovered bands can reveal you. Hunting cold probes still needs discovery and range.",
          command: { groups: [{ shipIds: ["OWN_HUNTER"],
            flight: { mode: "intercept", profile: "least-time", contactId: "DELIVERED_TARGET", range: 1000, horizon: 300 },
            systems: { laser: { enabled: true, mode: "track", targetId: "DELIVERED_TARGET" },
              deceiver: { effect: "conceal", mode: "track", targetId: "DELIVERED_TARGET", width: 0.7853981633974483,
                signalTargetId: "self", concealBands: ["drive", "laser", "deceiver"] } },
          }] } },
      ].map(({ command, ...recipe }) => {
        if (!registry) return { ...recipe, snippet: JSON.stringify(command) };
        const changes = command.groups.map(({ shipIds, flight: { mode, ...flight }, systems }) => ({
          hulls: shipIds, actions: [{ action: mode, ...flight }, ...Object.entries(systems)
            .map(([kind, settings]) => ({ action: kind === "laser" ? "fire" : kind, settings }))],
        }));
        const example = registry.call("orders", { snapshotId, stage: true, changes });
        return { ...recipe, ...(example ? { example } : {}) };
      }),
      counterplay: [
        "A 360-degree active sweep trades reach for coverage: round-trip echo falls as 1/R^4; gain caps at 8, so a narrow cue ranges sqrt(8) farther at matching hardware and duty. If the cue misses, widen the active search and keep a separate broad passive watch.",
        "Conceal suppresses emitted bands but leaves active reflection. Active beams reveal the sensor to distant passive receivers. Keep fresh local range at each firing hull or dart; a lone bearing or wide passive cross-fix cannot substitute for a fire-quality track.",
        `Jam acts on passive and active receivers. The residual jam ceiling is ${deps.Spectral.LAW.jamCeiling}x thermal; at saturation the echo range is about 30% of clean range at matching gains. A narrow receiver rejects off-axis jam but retains sidelobe noise. Close echoes can burn through.`,
        "Home-on-jam sharpens the jammer's bearing and reveals its deceiver type, not range by itself. Other resolved jammers can blur it. Cue an active look or build a qualified local cross-fix from fresh separated passive rays; an unfused bearing alone cannot authorize laser fire or strike.",
        `Delegate before execution: use JS reflexes, budget MD-1 watch options and reserve Luna for exceptions within granted authority.${editor ? ` Author the program with ${editor}.` : ""} Use captainFlightLock for plotted salvos when needed. A wake grants no new authority; verify capture flight and tasks after a dodge.`,
      ],
      sources: ["strategy-guide.html#tournament-v3", "strategy-guide.html#limits", "spec.html#rules-v21", "spec.html#spatial-module-damage",
        "spec.html#closest-approach-trigger", "spec.html#active-round-trip", "spec.html#jam-windows",
        "spec.html#home-on-jam", "spec.html#passive-cross-fix", "spec.html#squadron-captains"],
      topics: [...ctx.topics],
    };
  }
function rules(view, topic = "basics", registry) {
    const available = tool => !registry || registry.has(tool);
    if (!ctx.topics.includes(topic)) {
      const failure = ctx.error("topic", `Unknown rules topic '${String(topic).slice(0, 64)}'. Valid topics: ${ctx.topics.join(", ")}. reconfigure aliases regroup.`, ctx.topics);
      failure.issues[0].correctiveCall = { tool: "get_rules", topic: "basics" };
      throw failure;
    }
    if (topic === "regroup" || topic === "reconfigure") return { topic: "regroup", guide: "/spec.html#player-guide", text: ctx.topologyRules +
      (view.scope !== "receiver" ? ` Separate childId: ${deps.Commands.reconfigureChildId.description}` : "") +
      " Rescue gates are separate: proximity, relative speed, continuous 10 s coupling, local-fleet association, then a planning-boundary transfer or whole-source dock. " +
      (view.scope === "receiver" ? "Use only delegated own-hull topology tools. " +
        (available("preview_orders") ? "preview_orders forecasts own edits; rawAccess pages exact forecast data. " : "") :
        available("inspect_preview") ?
          "preview_draft then inspect_preview facet:rescue shipId:SOURCE targetId:RECEIVER combines their epochs, post-merge propulsion/escape, delivered threat exposure and objective clock. " : "") +
      "Proximity is not coupling or safe departure. Future partial transfers are not queued or simulated; reconfigure at a coupled boundary, then preview the receiver's escape. Exposure never guarantees survival." };
    if (topic === "tactics") {
      const guide = tacticsGuide(registry, ctx.snapshot(view) || "SNAPSHOT_ID");
      if (view.scope !== "receiver") return guide;
      return { topic, counterplay: guide.counterplay.slice(0, -1).concat(
        "Prepare permitted responses within displayed authority. Stage and submit only delegated own-hull edits; a wake grants no new authority. Reactions can arrive too late or interrupt excavation."),
        topics: ["navigation", "capture", "combat", "officers"], guide: "/spec.html#tactics-expressibility" };
    }
    const r = view.rules;
    const physicalFuseGuide = "An armed warhead detonates only with a live non-allied hull within 12 km. The integral detector ignores concealment, jamming and decoys; delivered closest approach is only a timing request. Surface impact destroys the hull without triggering a blast. ";
    const floor = r.minimumCommanderWindow ?? ctx.minimumCommanderWindow;
    const address = { snapshotId: ctx.snapshot(view) || "SNAPSHOT_ID" };
    const ownHull = view.own[0]?.id ?? "OWN_SHIP_ID", publicBody = view.bodies?.[0]?.id ?? "PUBLIC_BODY_ID";
    const example = (tool, args, fallback) => registry?.example(tool, args) ?? fallback;
    const hullExample = (action, fallback, hull = ownHull) => example("orders", { ...address, stage: true,
      changes: [{ hulls: [hull], actions: [action] }] }, fallback);
    const jammer = view.own.find(hull => hull.inventory?.some(m => m.type === "deceiver" && m.hp > 0))?.id ?? "OWN_JAMMER_ID";
    const approachExample = hullExample({ action: "capture-approach", bodyId: publicBody }, "the capture-approach action");
    const secure = ctx.secureSkirmish(r.scenario?.id), skirmish = secure ?
      `${r.scenario.id}: defender ${r.scenario.defenderSide} needs operational capture hardware and a live, unburnt drive anywhere in its fleet, on any hulls. It wins by securing the relic on site after excavation and coupling, or when the attacker becomes immobile. No edge flight is required. Attacker ${r.scenario.attackerSide} wins at the simulated limit, if all defender capture hardware or drives are gone, or if the relic is extracted first. Immobile armed attackers lose; unfinished excavation cannot save an immobile defender. Relics survive star impacts. Initial public work: ${r.scenario.excavationDone}/3600s excavation done, 300s coupling, ${r.scenario.remainingSecureTime}s remaining. Opposing active extractors stop unfinished excavation; manoeuvring away and resuming later is legal. Attacker starts ${r.scenario.attackerDistance}km at ${r.scenario.attackerSpeed}km/s: ${r.scenario.nominalApproachTime}s nominal coast/brake-to-orbit approach at the default ${r.scenario.approachFleetBudget}-point fleet's ${r.scenario.approachAcceleration.toFixed(3)}km/s² rated acceleration, plus ${r.scenario.engagementMargin}s engagement margin. Coast ${Math.round(r.scenario.approachCoastTime)}s before ${Math.round(r.scenario.approachBrakeTime)}s braking; a body-relative reference, not a gravity/curvature guidance guarantee. Pauses/contest extend work; securing at the limit wins for the mobile defender. ` :
      r.scenario?.id === "skirmish-v1" ?
      `Skirmish-v1: defender ${r.scenario.defenderSide} wins by extracting the single relic; attacker ${r.scenario.attackerSide} wins at the simulated limit or when all defender capture hardware is destroyed. Attacker extraction alone is not immediate victory. Ordinary excavation, coupling and realspace extraction apply. ` : "";
    const emissions = view.source.public?.emissions || deps.emissionDefaults;
    const laserEmission = emissions ? `strength ${emissions.laserStrength} for ${emissions.laserDuration}s per actually discharged laser` : "a small finite afterglow per actually discharged laser";
    const warheadEmission = emissions ? `strength ${emissions.warheadStrength} for ${emissions.warheadDuration}s per live detonating physical warhead` : "a finite flash per live detonating physical warhead";
    const text = {
      basics: (view.scope === "receiver" ? ctx.basicRules + ctx.bubbleBrief : ctx.commanderBrief) + (skirmish ? " Scenario override: " + skirmish : ""),
      objectives: `${skirmish || `Extract ${view.source.objectives?.target ?? r.victoryTarget ?? 2} relics for immediate victory.`}${!skirmish && r.simulatedTimeLimit ?
        ` Otherwise stop at ${r.simulatedTimeLimit} simulated seconds, not a decision counter. Rank extracted relics, then opposing destroyed non-warhead module purchase points, then draw. Opposing destruction totals are terminal-only. ${r.casualtyPolicy}` : ""}${skirmish ? "" : " " + ctx.endRules}${view.publicRelicSites?.length ?
        ` publicRelicSites lists genuine initial BODY locations, not live pickup availability. Public sites satisfy qualification without survey. ${r.objectivePlacement?.meaning || ""} Cargo routes and enemy hardware remain private delivered evidence.` : " Locate and qualify body sites using delivered evidence."}`,
      navigation: "Positions and velocities are local to their layer. " +
        (skirmish ? "Both fleets start in realspace (layer 0) near the public site. " :
          "Arrive in layer 2; reach bodies through separate adjacent 2→1 and 1→0 gateways. ") +
        (view.scope === "commander" ? ctx.formationBrief : ctx.receiverFormationBrief) + " " + (view.scope === "commander" ?
          `For body approach use ${approachExample}. It expands to capture-band orbit → capture → hold orbit, with separate goal timeouts; from layer 1/2 it first prepends translate legs through public gateways (optional gateways:[nodeId per descent], transitTimeout default 7200s). A hull capture leg steers toward its body only in layer 0; a moduleMissions capture task never steers. Capture defaults to orbit-only on hulls without a live empty capture module; capture:false requests orbit-only for every member. Each hull has its own arrival clock. Preview altitude, speed residual, delta-v and clearance per hull. This is not obstacle-avoiding route search. Flight facet:feasibility gives conditional braking/arming bounds; station with brakeFirst and strike with coastSeconds add ordinary staging legs, not guaranteed clearance. ` : "") +
        "Normal gateways preserve local velocity and have no docking-speed limit. Scales 1,.25,.0625 shorten routes, not the local 600 km/s cap. Cargo carriers cannot translate. Coast/burn are timed; goal legs require timeout and only advance on success; a failed leg stops later legs. Final timed burn coasts. Preview horizon is separate from turn duration. No quantum endpoint or catapult. Intercept least-time always finishes at entered-weapon-range, regardless of hardware; combat-flyby seeks laser opportunities, rendezvous matches velocity. Explicit mode:strike requires a live warhead and propulsion, including on freshly separated hulls; it homes on latest receiver-delivered ranged estimates to estimated fuse range (normally 6 km), not the 2,000 km staging range. Estimated entrance is not confirmed detonation. Missing or >180s-old tracks pause strike guidance until a usable own or relayed track arrives; the original timeout still applies. No ordinary collision damage is modeled; unarmed strike is rejected.",
      survey: `All planets and moons are hypotheses until delivered evidence qualifies or refutes them. Qualification needs ${r.surveyDwell ?? 120} effective evidence seconds and ${r.surveyDwell ?? 120} seconds span from recent (1800s) consistent observations. Evidence progress is not probability or a failed search. Narrow 45° sensing reaches roughly 100000 km versus ${ctx.nominalCoverage.radiusKm} km at 360° (reference, not a guaranteed detection). Survey can accumulate on flybys; orbit completion is not required.${r.defaultFleetPreset ? ` Orbit altitude defaults to ${r.orbitAltitude} km above the surface; an explicitly higher orbit does not guarantee survey range or resolution.` : ""} Inspect survey for exact candidates, qualified fixes, invalidations and local search results.`,
      capture: `Body capture independently requires a live empty capture module, layer 0, delivered site qualification, altitude ≤${r.captureAltitude ?? 160}km, velocity residual ≤${r.captureSpeed ?? 8}km/s against the body or either local circular orbit, ${r.excavationDwell ?? 3600}s shared excavation, then ${r.captureDwell ?? 300}s coupling. Missing evidence and bad geometry may coexist. Opposing eligible active extractors at the same site stop unfinished excavation; departure resumes unit-rate work, other sites are independent. Additional capture modules add slots, not excavation speed. Tied opposing coupling has no tiebreak. Contest is delivered own-operation state, not opposing identity or progress. Rows awaiting operating conditions list unmet own-state conditions and a recovery. Standalone capture can wait for evidence; sequence capture requires it. Loose cargo needs delivered mobile ID, ≤100km and ≤1km/s for20s. Destroyed carriers drop recoverable cargo. Impacts at planets, moons or the star return relics to an orbital site there; relics cannot be destroyed. ${secure ? "The mobile defender wins on site when excavation and coupling secure this relic; no edge flight." : `Extract cargo beyond ${r.outerRadius ?? 4000000}km in realspace; scoring clears cargo, not ship.`} No docking-speed restriction applies to gateways.`,
      combat: `Use delivered contacts only. ${ctx.hitConfirmation} Bearing wedges have no invented range. Ranged contact CV projections are assumptions, not bounds or promised hits. Uncertainty, freshness, line of fire, pointing, pulse energy, shields and cadence govern actual fire; lasers have no stored charge. A geometric flyby window is not fire permission. ${physicalFuseGuide}Observation, exposure, last contributing photon and delivery epochs are distinct; repeated relays do not refresh evidence. Cold signature is allocated across physical modules (original grouping baseline .3). Each live drive adds +6 × actual thrust/rated thrust (partial throttle is dimmer; emergency power reaches 1.5×, so +9); shields also brighten. Emergency power (flight emergencyPower:true, rules 15+) gives 1.5× rated drive force; each drive gains heat (minutes of full overdrive, cooling with a 120s time constant) and may burn out at a heat-dependent rate per second (from cold, about 1% per drive after a 2-minute sprint, so about 5% that a 5-drive hull loses one; about 70% per drive after 10 minutes). A burnout destroys only that drive; previews assume no burnout and report the risk. Presets: terminal (explicit strike with emergency power) and evasive (seeded lateral jinks). Active sensors add a directed retarded passive signature within their emitter cone (sensorPower/10). Actual laser discharge emits ${laserEmission}; its local afterglow follows launch velocity. Warhead detonation emits ${warheadEmission}, fixed at the event pose and surviving source death. Coincident emissions add before unresolved sensing, without revealing emitter counts/IDs or an authenticated firing/casualty label. Light propagates with delay and occlusion through ordinary passive sensing, pointing/duty/noise and thresholds; no free active range. Strategic sensing integrates finite arrival/duty windows against historical receiver state. Tactical sensing retains existing 0.5s samples; brief off-cadence exposures are not guaranteed detections. Afterglow is an illustrative optical/thermal approximation, not full thermal balance or calibrated balance.`,
      orders: ctx.topologyRules + " A ship patch changes only named fields. Omitting flight preserves its clocks; including flight replaces the whole route and restarts it even if identical. System/module edits do not restart navigation or capture. Forecast failures are bounded guidance failures, not proof every trajectory is impossible. " +
        (view.scope === "receiver" ? "Stage delegated own-hull edits when available. Submit staged actions or retain orders; neither seals a fleet turn." :
          !available("orders") ? "Assemble and validate the fleet before sealing deployment. Flight and system tasking start in planning." :
          ctx.orderLifecycle + " Any edit invalidates validation. Validate the exact draft ID at the same snapshot. Review unchanged coasters and own-state warnings; laser legality is not fire permission. Requested rollout is an upper bound; read actual elapsed time and interrupts."),
      officers: `Decisions inside the${floor}s commander window belong to captains. Standing (JS + MD-1 + Luna): JS handles reflexes, then MD-1 reviews material exceptions even without an authored watch. MD-1 can request Luna; unhandled faults go to Luna. Contact watch (MD-1 + Luna): assign compatible watch.options to distinct axes, up to six. MD-1 chooses or retains each axis in one call. The hull applies the combined order only if all choices agree and pass authority checks. A deterministic program defaults to at least30s between routine MD-1 checks; watch.decisionSeconds sets an explicit interval. Acknowledged damage and capability loss do not keep a timer running. Hold (commander only): mode:'hold' disables model wakes, not deterministic JS or reflexes; fleet hold:[ids] just acknowledges unchanged orders. Active squadron blocks handle routine member alerts; the leader reviews plan failures. Quiet hulls do not wake. ` +
        (view.scope === "receiver" ?
          "When assigned planning compilation, open the program editor, compile the verbatim directive, and submit the result for commander review. You do not seal fleet turns. " :
          "In planning, use the advanced program editor to stage verbatim orders (up to4000 characters). Validate to start compilation or adopt the recorded program; seal installs the reviewed revision. ") +
        "Planning compilation has a150s default wall deadline and costs no simulated time or execution wakes. Pending or failed compilation leaves installed flight, systems and reflexes in force. Commander entries win matching IDs. Three tiers: deterministic reflexes first; Decision1 chooses executable standing options or an eligible captain wake; captain uses own-hull tools within intent and authority. MD-1 skips a no-op-only watch. Missing fresh tracks mean unavailable hooks, not an empty region. Reviews occur on changed triggers and while one stays live; watch.decisionSeconds is 15–600s. MD-1 defaults to 10 calls per hull per own turn; watch.reserveDecisions protects 3 by default for configured watch.reserveSignals. MD-1 exhaustion does not suppress ready structured Luna wakes. In execution, tool rounds cost5 simulated seconds, including reads/submission; parallel calls count once, maximum10 rounds. Actions apply at wake +rounds×5s. Default per-hull rolling60s Luna allowances: routine1, urgent2, separate. Own material damage, fresh enemy threat and objective risk use urgent; routine continuation cannot spend it. Failed invocations spend their lane. Suppressions appear in notices.wakeBudget or notices.md1Budget and officers trace. Pending recorded actions still fence another wake. New commander orders supersede pending actions. Options {id,label,chooseWhen,action} use receiver-local hooks; change gives concrete orders. Structured wakes fire when newly met; text wakes ask yes/no. At most16 options/wakes/points and64 bound alternatives. Missing or physically blocked actions are not offered. Shield-low uses shieldBelow; shield-draining uses secondsToEmpty from own measured depletion. evade-and-shield with orders omitted installs deterministic reflexes without model compilation. Escapes require public-body clearance, then rank sampled exit from delivered enemy nominal reach and range gain; beam-only evidence ranks away displacement with range unknown. Inspect officers policy for setting owners/epochs, trigger overrides and separate installed/staged/pending changes. Validation warns when a response can overwrite an explicit module schedule. Boundary hull rows confirm installation and compile state. standing/directive/history facets retain exact intent, program and trace. Latency: reflex no model; warm MD-1 ~0.3–1s wall/0s sim; execution captain ~25–60s wall/5–50s sim. Simulation pauses during officer wall time.",
      cadence: view.scope === "receiver" ? `Ship decisions occur during execution under standing-order authority, including first material own failures. The commander has a ${floor} s minimum for each nonterminal window, even in combat; only terminal game end or match stop may end earlier. Keep reacting in-turn without waiting for that floor. Existing flight and mission clocks continue unless an authorized change replaces them. A captain submission is not an extra fleet planning turn.` :
        view.source.decisionCadence === "fixed-planning" ?
          `Fixed planning uses a ${r.fixedPlanningWindow ?? 600}-second sync grid. continueWindows counts your next 1–6 grid marks; only your own eligible events can bring your decision forward. commandLimits.durations lists your legal choices, including ${floor} seconds for an eligible brief flyby if a mid-window wake remains. Explicitly list unchanged commandable hulls in continue or acknowledge deliberate reserve in hold; neither restarts standing orders. Read requested/agreed/actual durations.` :
          `Planning is paused. Execution requests default to ${view.source.commandLimits?.defaultDuration ?? r.strategicTurn ?? 900}s and allow up to ${view.source.commandLimits?.maxDuration ?? r.maxStrategicTurn ?? 3600}s at this boundary. Read requested/agreed/actual durations; no automatic continuation.` + ctx.interruptBrief,
    };
    text.combat += ` ${ctx.laserTargeting} Track mode accepts targetIds:[A,B,C], 1–64 fleet or receiver-local IDs in priority order; omit targetId to use A, or make A equal targetId; null clears. Each hull resolves every ID to its own delivered track; IDs naming the same merged track keep its first position (TARGET_PRIORITY_MERGED note). Validation names each hull's own/relayed age or none-yet source and warns LASER_TARGET_UNRESOLVED for a hull holding no delivered track for its targets. Changing the primary targetId or leaving track mode clears an inherited list unless explicitly supplied. Without a list, an explicit target permits only itself and its enemy interposer chain, not arbitrary unrelated contacts. Validate/preview warn FRIENDLY_BEAM_OBSTRUCTION when another own hull is predicted in a firing line (lasers withhold fire there); the warning suggests a separation.`;
    text.combat += " Friendly-beam obstruction reports the representative own blocker, fix/evaluation epochs, actual/required angular and lateral clearance, and additional separation in km. Move that hull off the line or change the firing line and preview again; the conservative swept envelope is not a future clearance guarantee. Conditional previews check the same gate when receiver-friendly navigation exists, otherwise explicitly mark it unchecked.";
    text.navigation += " " + (ctx.tacticsBrief.replace("Friendly/contact references need fresh receiver-delivered navigation.",
      "Friendly references use exact current allied kinematics; enemy references need fresh receiver-delivered evidence.")) +
      " Own-ship rendezvous supports emergencyPower with the same heat/burnout risk as other powered legs. Waypoint x,y,vx,vy are barycentric local coordinates at actual leg activation: linear motion, not a body's curved orbit. Use orbit/capture bodyId for body-relative work. Timeout diagnostics report unmet residuals and limits; a precise cover orbit must match circular velocity and any requested phase, unlike a capture-band handoff.";
    text.navigation += " All same-side hull IDs, layers, positions, velocities, radii and ended state are exact now, across layers, without radio delay or navigation uncertainty growth. This does not share allied module health/damage or future maneuvers." +
      (" Allied hull chains share a contact picture: same-layer links join below150,000 local km and drop above180,000. Separate bubbles receive reports after processing plus nearest-member light delay; splitting preserves old knowledge, never refreshes its age. Fire control and strike arming use each acting hull's own geometry.");
    if (view.scope === "commander") {
      text.navigation += ` Use ${hullExample({ action: "orbit", hold: "station", bodyId: publicBody }, "orbit with hold:station")} to match the body's motion at the hull's current altitude and map angle. Zero barycentric velocity does not match a moving site. Preview clearance and convergence.`;
      text.orders += ` Jam via ${hullExample({ action: "deceiver", settings: { mode: "jam", targetId: publicBody, width: .35 } }, "choose deceiver mode:jam", jammer)} or use heading in radians. A schedule repeats on absolute match time; omit it for continuous jamming. Set enabled:false to silence the emitter. Flight is unchanged. Existing groups are retasked unless you replace assignments. Inspect ship facet:jamming for owners, windows and coverage gaps.`;
      text.officers += " Hardware loss/transfer rechecks coverage: CAPTAIN_COVERAGE_DEGRADED names ineligible entries and eligible/prepared counts. Authored orders remain installed; restoring hardware re-admits them. Inspect ship facet:effective-captain; its correctiveCall stages prune-captain to remove unsupported entries/permissions, then validate/seal. No prepared reflex means default/model coverage only. Own captain.damage distinguishes observed ownership-interval loss, the commander window ledger and transferred carried history. Prepared fire responses bypass providers at the next own review.";
      text.combat += " inspect contact facet:audit (optional shipId receiver) pages alias/local address, priority, original evidence/probability epochs, current first gate/lane and sensor cue owner in compact rows; fire-control expands those same cells. inspect orders facet:effective-orders separates intentional commander groups/modules, installed presets and captain amendments, with recorded restoration eligibility; later commander edits keep their fields.";
      text.combat += " Contact facet:apertures pages authored cue/local alias, own-module return, freshest delivered evidence, standing fire gate and applied writer. Optional shipId selects a receiver. ACQUISITION_BLOCKED promotes sustained missing measurements before damage; unknown pulse counts stay unknown. Explicit sensor groups shadow hull settings. Designation and extra bearings alone do not supply range.";
      text.combat += " inspect contact facet:picture groups likely-same-object estimates with age/uncertainty; no identity or targeting fusion. Open a row's members for exact addresses; full/history retain raw hypotheses. lookup resolves aliases per receiver. Names inside addresses identify own receiver provenance, not authenticated enemy hulls. map lookup:{alias,snapshotId} resolves snapshot-local T/B labels without another image. Own loss causes cite delivered blast/laser receipts when known; shields do not stop blasts.";
      if (available("preview_draft")) {
        text.navigation += " Optional preview_draft approach:{shipIds:[ID1,ID2],bodyId:PUBLIC_SITE,rangeKm:100,toleranceSeconds:5} (or contactId instead of bodyId) compares integrated range-entry arrivals and a separate constant-velocity cold-coast reference. Unknown arrivals cannot pass together; coast does not silence other systems. Skirmish objective protectedContest reports live capture hardware, configured shields and full-route delivered-threat exposure versus the public/own-reading securing lower bound; future shield charge, hits and survival remain unknown.";
        text.navigation += " Every preview includes coordinationSummary: final-goal ETA/spread, payload100km range-entry/cold-CV checks and full-route threat time/first range relief. Range relief is not body cover; capture eligibility is not continuous attendance. inspect_preview facet:coordination pages8 hulls; facet:status/recovery_status names pending, failed or interrupted attempts and the prior completed forecast.";
        text.navigation += " blastClosePass reports residual nominal/3sigma time and closest approach to delivered enemy CV estimates against the12km blast reference plus own radius. Missing threats/arming/manoeuvres stay unknown. A clear public-surface route is not blast-safe. Maps without previewId are no-gravity/no-guidance sketches; preview the authored strike horizon and stage beside a blocking public body before a later strike leg.";
      }
      text.cadence += ` Every nonterminal window, including each continuation window and severe combat losses, has a ${floor} s floor. Only terminal game end or match stop may end earlier. Early notices retain original epochs; worsening-loss tiers still qualify, and captains keep reacting in-turn under standing authority. Reasons stay side-private.`;
    }
    if (view.scope === "commander" && available("preview_draft")) text.navigation += " Preview exposure covers all sampled route legs, including after arrival, through its stated epoch; union durations avoid duplicate-hypothesis double counting. Unassessed time and absent ranged threats remain unknown. Optional preview_draft propulsionLoss:{shipId,legIndex?} forecasts zero-thrust coast now or at a reached leg start, with public impacts/boundary geometry and delivered-threat exposure. inspect_preview facet:'propulsion-loss' pages its samples. It preserves mass/radius and predicts no failure epoch, new evidence, rescue or combat survival. Station ETAs label commanded/rated/emergency guidance; emergency can arrive later.";
    text.combat += " Doctrine/fitted armed shields default to sync-open linked to the hull laser; unarmed shields stay steady. The linked shield stays raised and lowers only for each actual pulse (pulseDuration per laserCadence at most); withheld or blocked fire keeps it up. Steady is continuously raised regardless of its stored schedule. Shield warnings report persistent obstruction or the compatible scheduled firing-time fraction over the requested rollout, not guaranteed pulses. Inspect ship facet fire-control for last-rollout per-target emitted pulses, aggregated rejected aim evaluations, named blockers, reach shortfall, shield blocks, estimate age/1-sigma radius and standing intent. Public-body recoveryForecast is frozen public geometry plus the delivered estimate: preview its waypoint, not a guaranteed route or shot. Optional systems.laser.maxEvidenceAge (0–86400 s, null clears; exact-module missions too) stops fire beyond original measurement age in both engines and standing captain orders. Omitted/null preserves defaults. Eliminate warns non-blockingly after 30 s: refresh sensing, retarget, set an age stop or disable fire. Evidence trends show support updates after own fire, never hits/kills. Emission cessation needs comparable delivered emission measurements; missing support alone cannot establish it.";
    text.combat += " Inspect ship facet engagement (omit id for the fleet summary) for battery intent, receiver-local aliases/merge epochs, original evidence age versus firing limits, current conditional gates, last-window pulses and recovery alternatives. A stale primary permits the next eligible listed target, not unrestricted auto; switching to auto is an explicit edit with firePolicy:standard and targetIds:null. Historical noEligibleTarget and rejected evaluations are scoped to their reported window, not current eligibility. Emitted pulses do not confirm enemy hits or shield absorption.";
    if (view.scope === "receiver") text.combat = text.combat.replace("omit id for the fleet summary", "omit id for this hull");
    if (view.scope === "commander") text.navigation += ` Optional map PNG: layer defaults to 0; focus uses a body/site, own ship or delivered contact ID, center+radiusKm or bbox in local km. size standard is 1280x960, large 1600x1200. Toggle standing/draft/coverage/uncertainty/gateways/sites/extraction; coverage defaults off, the others on. coverageRadiusKm defaults to ${ctx.nominalCoverage.radiusKm} nominal km, not detection. horizonSeconds defaults to 600 (max 3600) for coast/burn sketches without gravity or guidance; dotted goal links are intent. previewId reuses only a current-draft numerical forecast; select its explicit alternative name when offered. The legend distinguishes gateways from ships; names and exact bodyIds identify sites.`;
    if (view.scope === "commander" && available("ballistic_aim")) text.navigation +=
      ` Contact-free cold plot: ${example("ballistic_aim", { ...address, shipId: ownHull, bodyId: publicBody, coastSeconds: 240 }, "request a ballistic preview")} returns an explicit gravity-aware boost; coast until:{contactId:'any-contact',range:2000}, then strike contactId:'gate'. Public bodyId/range gates use surface distance by default; after one, nearest-contact waits for receiver-delivered range. Full preview checks clearance; guided orbit/approach legs burn and are not cold coasts.`;
    if (view.scope === "commander" && available("inspect_preview")) text.navigation +=
      " Preview routeSafety unifies clearance/coverage, capture eligibility, exposure, arming and objective gap. preArmRisk names unarmed exposure to delivered laser evidence. For a staged direct strike, preview_draft with shipId or inspect_preview facet:route. For v21 strikes, read the route result first: the physical trigger is not evaluated and guidance runout is conditional. Predictive nominalPass uses the held estimate and age/sigma gates at evaluatedAt; not-sampled means no sample. Fixed-radius heldTargetGeometry is not a pass, hit or arming gate. blastRadiusKm is damage range, not an arming gate. No preview predicts survival.";
    {
      const { jamCeiling: cap, maxTaskBands } = deps.Spectral.LAW;
      text.combat = text.combat.replace("Cold signature is allocated across physical modules (original grouping baseline .3).",
        "Every live module emits cold .05 in its kind's band (drive, sensor, laser, shield, deceiver, capture, warhead, quantum-endpoint); activity brightens its own band. " +
        "Unresolved nearby emitters add band vectors before sensing, so a distant return reports the summed spectrum, not member counts. Admitted passive returns may carry spectrum: present, weak or not-detected with an upper bound (never proof of absence); fused contact bands decay with age. " +
        `Deceiver conceal splits power across up to ${maxTaskBands} disjoint concealBands and projectBands. Cloak-vessel minimizes the steady return from self or a same-layer ally; hide-identity prioritizes its warhead, capture, laser and shield bands. Clear manual lists when using either preset. Focused displace shifts passive bearings; bearingOffset sets a signed cap in radians. Project adds a separate passive phantom at bearingOffset (default +.15 rad), with projectBands (default drive and laser). It provides no active echo. The ew-screen squadron block points these effects at a leader-delivered threat. Relic beacons, capture activity and warhead flashes cannot be altered. Jam raises the noise floor inside its transmit cone, up to ${cap} thermal units above the floor of 1. Home-on-jam sharpens passive bearing and reveals type, never range. Inspect a ship's sensing facet for sensorHealth. systems.sensor.excludeFromFusion removes that hull's passive rays from shared fixes without disabling local reception or active echoes. ` +
        "Active ranging is a round trip: the echo falls with the square of both the outbound and return range (1/R⁴ for one hull), so it reaches far less than passive detection of the same hull's emission. A narrow cued beam concentrates transmit power and receive gain; a wide or 360° sweep ranges about √8 times shorter. The echo grows with the target's live hardware (range ∝ fourth root of live module count; destroyed modules reflect nothing). Echoes lose to jam with range, so every active receiver has a burn-through range. Going active is conspicuous: the beam is a sensor-band emission (brighter in a narrow beam) that enemy passive receivers inside it detect many times farther than it can range them.");
      text.combat = text.combat.replace("Active sensors add a directed retarded passive signature within their emitter cone (sensorPower/10). ", "");
      text.officers += " contact-band {band,minConfidence,maxAgeSeconds,rangeKm?,closing?} works as a wake, option precondition or prepared response when:'contact-band' (contactBand field); action refs accept nearestBand:<module kind>. Default captains also wake on a closing warhead-band contact; that is a wake, not an automatic evasion.";
    }
    text.combat += " Warheads are inert outside strike. arm:'terminal' (default) latches at fresh own delivered ranged target distance ≤armRange (default100km,12–2000); bearings, stale/future or foreign evidence cannot arm. arm:'immediate' arms 0.5s after this strike leg starts. Ends/replacements disarm; regrouping never transfers arming. Detonation requires a physical opposing hull in fuse reach. A delivered estimate can schedule a fuse check but cannot trigger a blast on its own. Optional fuseRadius:1–12 sets the fixed proximity radius. fuseMaxSigma:1–2000 km and fuseMaxAge:1–180s (default off) gate predicted checks, not physical proximity. Propagation and relays do not refresh measurement age.";
    if (view.publicRelicSites?.length) {
      text.survey = "Public starting sites already qualify without hidden search. Their permanent list is not current occupancy. Own authenticated pickup or completed empty-search evidence can refute a new pickup. Other body/mobile sensing remains receiver-local.";
      text.capture = text.capture.replace("delivered site qualification", "public starting-site knowledge or delivered site qualification")
        .replace("Standalone capture can wait for evidence; sequence capture requires it.", "Public site knowledge also qualifies sequence capture; neither form bypasses physical geometry, excavation or coupling.");
    }
    text.survey += " Inspect survey facet:cargo for delivered mobile fits, optionally by local track id. Newer channel bearings may belong to another track. Only a revised fit updates its motion estimate; constant-velocity projections cannot establish ownership or site occupancy.";
    if (r.signalPropagation === "instant-v1") {
      text.combat = text.combat.replace("directed retarded passive", "directed instantaneous passive")
        .replace("Light propagates with delay and occlusion", "Information propagates without travel delay, with occlusion");
      text[topic] = `${r.experiment} ${text[topic]}`;
    }
    const captainUpdates = "Inspect ship facet:captain-timeline for one effective-control receipt: authored/effective module values, writers/shadows, local aliases and original measurement ages, current trigger values/gates, causal fire/decline receipts and return/override consequences. Remaining routine/urgent wake budgets stay in officers trace; routine continuation cannot consume urgent capacity. Preview/validation CAPTAIN_TERRAIN_DIVERSION uses the runtime safety law and names the diversion and objective cost; raw route ETA no longer holds after diversion, and return time remains unknown. current and clocks requests jump past historical/settings pages. Preview/validation captainPolicy.reflexes.departurePreview reports validated evasion returns, conditional geometry regain, coupling-reset cost and other own extractors' independent clocks; whileExtracting:hold previews no departure. Hardware loss or future contest can prevent return. " +
      "A wake adds no authority: use the displayed flight, system and topology delegation; core public-surface braking remains independent. Presets scope named writers; situation captainAuthority shows live permissions and next trigger/action. " +
      "evade-on-fire needs drives, not shields: params:{power:1,duration:10,cooldown:30,maxCount:3}. Received beams or new damage trigger a body-clear lateral burn using fresh received bearing, else a delivered enemy track; no direction means no burn and a diagnostic. Restore prior flight/clocks unless superseded. Capture hulls require params.allowFlightChange:true and burn authority, explicitly permitting site departure. No shield writes or model compile when orders are omitted. " +
      "evade-and-shield and sustained-cover also require allowFlightChange:true on driven objective/capture hulls, plus authority for their escape/withdrawal mode. " +
      "hold-station params:{bodyId|friendlyId,offset:{x,y},priority?:'time-to-impact'|'nearest'|'threat-utility'} expands to ordinary station flight, auto lasers and shields sync-open with lasers even under fire (steady without lasers); no shield-on-fire closure. Omit orders for no model compile. " +
      "Defensive presets (including hold-site, shield-on-fire and evade-and-shield) accept params.shieldMode:'auto'|'steady'|'sync-open'. Auto sync-opens with own lasers when installed, otherwise steady; explicit steady blocks own pulses. Quiet recovery restores exact prior settings, retaining newer commander edits; sustained-cover resumes flight only. " +
      "hold-site params.withdrawal explicitly adds shield-low/depleted-bank withdrawal: author shieldBelow, shieldBasis, 1–4 alternatives and return:{quietSeconds,maxAwaySeconds,...objectiveLimits}; capture hulls also need allowFlightChange:true. Only authored alternatives, one 1–30s burn or public-body cover, flight-only writes, ordinary forecasts/authority. Excavation kept; unfinished coupling restarts. No survival guarantee. " +
      "shield-low re-arms five percentage points above its trigger on the same basis. Optional rearm:{shieldAtLeast:.6,shieldBasis:'aggregate',cooldownSeconds:30} replaces that clear condition; shield recovery must first be below then cross that threshold, and all named gates must hold. Cooldown alone allows repeats while low; re-arming never restores settings. Captain status shows readiness and recovery separately. " +
      "Inspect orders or officers facet:defence for paged bank arcs, reserve, response thresholds, effective before/after module states/owners, restoration skips and firing gates. CAPTAIN_RESTORATION_DISABLED flags intended fire still disabled after recovery. Overlapping recoveries use the original baseline and keep newer commander edits. Rehearsal shows launch predicate actual/threshold, bounded review transitions and labelled CV forecasts; unknown acquisition timing stays null. Sensorless launch uses delivered allied range, never a worker's undelivered evidence. Friendly obstruction notices name clear-fire-lane and unprepared hulls; flight authority is required. CAPTAIN_EVASION_SURFACE_RISK flags sampled install-time geometry; no safe candidate retains the program. Schedules retains exact writes/readiness/cadence. NO_PREPARED_REFLEXES lists valid presets/corrective calls; deployment suggestions wait for planning. CAPTAIN_LATE_DEFENCE warns when exposed hulls wait for damage/depletion. CAPTAIN_GUIDANCE_SUPPORT_DISABLED warns of disabled support for a friendly follower. Follow cursors. Dropped results name cause/recovery. Coverage is not survival proof. IDLE_DRIFT uses own/public geometry; station/hold remains the commander's choice.";
    if (["navigation", "combat", "orders", "officers"].includes(topic))
      text[topic] += " Contact guidance needs refresh: systems.sensor:{mode:'track',targetId:DELIVERED_LOCAL_ID,active:true,width:RADIANS} cues a contact; a public body cue does not follow nearby contacts. Whole-system fields retask existing groups; explicit groups replace assignments, so retain other groups when editing only one. Each allied receiver needs its own delivered address (inspect contact facet addresses). CONTACT_GUIDANCE_REFRESH_UNSUPPORTED names receivers/apertures and a correctiveEdit when no nominal active-refresh aperture covers the horizon. Refresh is not assessed for generic contact gates or unbound strike selectors; preview_draft can show a nominal selection, not install it. This sampled CV/uncertainty check is not a detection or relay guarantee; qualified passive fixes need separate evidence.";
    if (["orders", "officers"].includes(topic))
      text[topic] += " The ship captain-timeline receipt joins directive authority, module owners, reflex gates and returns. " +
        (view.scope === "receiver" ? "The commander can reapply authored hull values through module/group shadows; inspect the receipt before requesting that review. " :
          `${hullExample({ action: "resolve-shadows", setting: true }, "Resolve shadows")} reapplies authored hull values through groups/module overrides without removing independent groups or reflexes; validate and seal. `) +
        "Regroup transfers obey the receiver's captain, not the source's program: CAPTAIN_REGROUP_SHADOWED names changed fields. Jam-blocked ranging reports original own noise, conditional burn-through and delivered home-on-jam bearings only. Point/intercept watch verbs offer a sensor cue or a bounded 10s quarter-power closing burn only within existing authority; closing interrupts the route, does not promise detection and has no automatic return.";
    if (["orders", "officers"].includes(topic))
      text[topic] += ` Named JS doctrines: ${example("open_program_editor", view.scope === "receiver" ? {} : address, "open the advanced editor when available")}. ` +
        (view.scope === "receiver" ? "Use the editor within delegated authority." : "Author for named hulls; validation dry-runs every doctrine and seal installs.") +
        " Read the officers doctrineReference for the receiver-local source signature. Outputs hold only their written fields; null/{} restores prior settings without undoing newer commander edits. Errors/fuel timeouts keep standing orders and appear with ship, program, field, budget and recovery in doctrineErrors/turn reports. Decision1 options may select doctrine:NAME after doctrineDwellSeconds (default30).";
    const defender = view.own.find(hull => hull.inventory?.some(m => m.type === "shield" && m.hp > 0));
    const contingencyExample = topic === "officers" && registry?.call("edit_program", { ...address, hulls: [defender?.id ?? ownHull],
      program: { responses: [{ id: "reserve", when: "shield-low", shieldBelow: .3, description: "Steady this bank on low reserve.",
        orders: { moduleMissions: [{ moduleId: defender?.inventory.find(m => m.type === "shield" && m.hp > 0)?.id ?? "OWN_SHIELD_ID",
          kind: "shield", settings: { strategy: "steady" } }] } }] } });
    return { topic, guide: "/spec.html#player-guide", text: (text[topic] +
      (["officers", "orders"].includes(topic) ? " " + captainUpdates : "")).replace(/\b(the|nominal|up to|with|default|cost|rolling|maximum|at most|below|above|after|within|at|least|draining|for|fresh|gain|hard|layer|most|pages|payload|routine|to|tool|urgent|worsening|minimum|Bounded|cap|and)(?=\d)/g, "$1 ")
      .replace(/(\d)(km|ms|s|Hz|J|MW)\b/g, "$1 $2")
      .replace(/survey\. {2,}Cargo/g, "survey. Cargo"),
      ...(topic === "officers" ? { doctrineReference: deps.Commands.captain.properties.doctrines.items.description,
        contingency: {
        ...(contingencyExample ? { example: contingencyExample } : {}),
        alternatives: "damage with minHpLoss, or shield-draining with secondsToEmpty; inspect ship modules for your exact IDs.",
        effects: "Prepared responses need no model compilation or calls to run. MD-1 reviews material exceptions and can request Luna judgment unless held. A response changes only its named fields at the next own review when its trigger fires. Re-arming does not restore schedules. Validation lists trigger and write scope; inspect officers policy for owners and overrides.",
      } } : {}),
      ...(view.publicRelicSites?.length && ["basics", "objectives", "capture", "survey"].includes(topic) ? { publicRelicSites: view.publicRelicSites } : {}),
      constants: topic === "combat" ? { emissions: emissions || null } : ctx.pick(r, topic === "capture" ? ["captureAltitude", "captureSpeed", "excavationDwell", "captureDwell", "excavationContest", "looseCaptureRange", "looseCaptureSpeed", "looseCaptureDwell", "outerRadius"] :
        topic === "navigation" ? ["maxSpeed", "maxFlightLegs", "maxFlightHorizon", "layerScales", "gatewayAperture", "gatewayLayout"] :
        ["basics", "objectives"].includes(topic) ? ["relicCount", "victoryTarget", "budget", "deploymentBudgetPolicy",
          "objectiveVisibility", "objectivePlacement", "simulatedTimeLimit", "timeLimitRanking", "casualtyPolicy", "executionWindow", "timeLimit"] : []),
      topics: ctx.topics };
  }
function defencePatch(ship, command) {
    return (command?.groups || []).filter(g => g.shipIds?.includes(ship.id))
      .reduce((out, g) => ({ ...out, ...g,
        systems: { ...out.systems, ...Object.fromEntries(Object.entries(g.systems || {})
          .map(([type, fields]) => [type, { ...out.systems?.[type], ...fields }])) },
        moduleMissions: { ...out.moduleMissions, ...Object.fromEntries(Object.entries(g.moduleMissions || {})
          .map(([id, fields]) => [id, fields === null ? null : { ...out.moduleMissions?.[id], ...deps.Commands.normalizeModuleTask(fields) }])) } }), {});
  }
function defenceSummary(view, ship, command = {}) {
    const patch = defencePatch(ship, command), program = patch.captain || ship.captain?.program;
    const banks = (ship.inventory || []).filter(m => m.hp > 0 && m.type === "shield");
    const responses = program?.responses || [];
    return { shipId: ship.id, banks: banks.length, reflexes: program?.responses?.length || 0,
      reserve: banks.length ? banks.slice(0, 4).map(m => [m.id, ctx.rounded(m.shieldCharge / (m.shieldCapacity ?? view.rules.shieldCapacity))]) : null,
      ...(banks.length > 4 ? { omittedBanks: banks.length - 4 } : {}),
      triggers: responses.slice(0, 3).map(r => [r.id, r.when, r.shieldBelow ?? r.secondsToEmpty ?? r.coverageBelow ?? r.cover?.reserveFraction ?? null,
        r.shieldBasis ?? null, r.evasion ? `${r.evasion.direction || "lateral"} ${r.evasion.power}×${r.evasion.duration}s` :
          r.orders?.systems?.shield?.strategy ?? "module/flight writes: inspect defence",
        r.revert ? `restore ${r.revert.restore || "orders"} after ${r.revert.afterSeconds}s quiet` :
          r.cover?.return || r.escape?.return ? deps.CaptainOrders.returnLabel(r.cover?.return || r.escape?.return) :
          r.cover?.resume ? `resume after ${r.cover.clearSeconds}s quiet` : r.evasion?.return === false ? "no automatic return" :
          r.evasion ? "prior flight unless superseded" :
          r.cover || r.escape ? deps.CaptainOrders.returnLabel(null) : "until superseded"]),
      ...(responses.length > 3 ? { omittedTriggers: responses.length - 3 } : {}),
      inspect: { kind: "officers", id: ship.id, facet: "defence" } };
  }
function reflexWarnings(view, command = {}, plan, { draftId, compact = false } = {}) {
    if (view.source.phase === "deployment" || plan) return [];
    const groups = new Map();
    for (const ship of view.own) {
      if (ship.alive === false || !ship.inventory?.some(m => m.hp > 0)) continue;
      const patch = defencePatch(ship, command), program = patch.captain || ship.captain?.program;
      if (program?.responses?.length) continue;
      let validPresets = deps.CaptainOrders.reflexPresets(ship);
      const requiresFlightChangePermission = !validPresets.length && ship.inventory.some(m => m.hp > 0 && m.type === "drive") &&
        ship.inventory.some(m => m.hp > 0 && m.type === "capture");
      if (requiresFlightChangePermission) validPresets = deps.CaptainOrders.reflexPresets(ship, { allowFlightChange: true });
      const recommended = validPresets.includes("hold-site") ? "hold-site" :
        validPresets.includes("evade-on-fire") ? "evade-on-fire" : validPresets[0];
      const key = JSON.stringify([recommended, compact ? null : validPresets, requiresFlightChangePermission]);
      if (!groups.has(key)) groups.set(key, { ships: [], validPresets, recommended, requiresFlightChangePermission });
      groups.get(key).ships.push(ship.id);
    }
    const change = ({ ships, recommended, requiresFlightChangePermission }) => ({
      hulls: ships, actions: [{ action: "captain", program: { presets: [requiresFlightChangePermission ?
        { name: recommended, params: { allowFlightChange: true } } : recommended] } }],
    });
    const stage = changes => ({ tool: "orders", arguments: {
      snapshotId: ctx.snapshot(view), ...(draftId ? { draftId } : {}), stage: true, changes,
    } });
    const rows = [...groups.values()];
    if (compact && rows.length) {
      // A turn notice can combine compatible edits, but must never opt a site holder into departure.
      const safe = rows.filter(row => row.recommended && !row.requiresFlightChangePermission);
      const shipIds = rows.flatMap(row => row.ships);
      return [{ code: "NO_PREPARED_REFLEXES", shipIds, [ctx.reviewSubjects]: shipIds, blocking: false,
        ...(safe.length ? { correctiveCall: stage(safe.map(change)) } : {}),
        recovery: "Stage only to replace policy on listed hulls. validate_draft gives presets and departure permissions." }];
    }
    return rows.map(({ ships, validPresets, recommended, requiresFlightChangePermission }) => ({
      code: "NO_PREPARED_REFLEXES", shipIds: ships, [ctx.reviewSubjects]: ships, blocking: false, validPresets,
      message: "No prepared reflexes; model wakes may arrive after hull loss." +
        (requiresFlightChangePermission ? " Listed presets require explicit site-departure permission." : ""),
      ...(requiresFlightChangePermission ? { validWithParams: { allowFlightChange: true } } : {}),
      ...(recommended ? { correctiveCall: stage([change({ ships, recommended, requiresFlightChangePermission })]) } : {}),
      recovery: recommended ? "Review before replacing captain policy. Stage with correctiveCall, then validate_draft and seal_draft." :
        "No parameter-free defensive preset fits this hardware; explicitly prepare receiver-local systems responses or retain orders.",
    }));
  }
function defenceWarnings(view, command = {}) {
    return view.own.flatMap(ship => {
      if (ship.alive === false || !ship.inventory?.some(m => m.hp > 0)) return [];
      if (!(ship.incomingBeams?.groups || []).some(g => view.time - g.lastAt >= 0 && view.time - g.lastAt <= 60)) return [];
      const patch = defencePatch(ship, command), program = patch.captain || ship.captain?.program;
      const reactions = program?.responses || [];
      if (!reactions.length || reactions.some(r => r.when === "incoming-beams" || r.when === "shield-draining" ||
          r.when === "shield-low" && r.shieldBelow > 0 || r.cover?.reserveFraction > 0)) return [];
      return [{ code: "CAPTAIN_LATE_DEFENCE", shipId: ship.id, blocking: false,
        message: `${ship.id}: incoming-fire exposure, but prepared defence waits for damage or coverage loss; depletion can be irreversible before the next commander boundary.`,
        recovery: "set_captain_orders with preset:'hold-site',params:{shieldFraction:.45,shieldBasis:'lowest'} on shielded hulls, or preset:'evade-on-fire' with explicit flight permission. validate_draft then seal_draft.",
        inspect: { kind: "officers", id: ship.id, facet: "defence" } }];
    });
  }
function defenceTable(view, ship, command = {}) {
    const patch = defencePatch(ship, command), program = patch.captain || ship.captain?.program;
    const responses = program?.responses || [];
    const latest = (ship.incomingBeams?.groups || []).filter(g => view.time - g.lastAt >= 0 && view.time - g.lastAt <= 60)
      .sort((a, b) => b.lastAt - a.lastAt)[0];
    const banks = (ship.inventory || []).filter(m => m.type === "shield").map(m => {
      const mission = deps.Commands.moduleSettings(ship, m, patch), heading = mission.heading, width = mission.width;
      const covers = !latest ? null : mission.enabled === false ? false : width >= 2 * Math.PI - 1e-6 ? true :
        mission.mode === "fixed" && ctx.finite(heading) && ctx.finite(width) ?
          Math.abs(Math.atan2(Math.sin(latest.bearing - heading), Math.cos(latest.bearing - heading))) <= width / 2 : null;
      return { record: "bank", moduleId: m.id, operational: m.hp > 0,
        reserve: { charge: m.shieldCharge ?? null, capacity: m.shieldCapacity ?? view.rules.shieldCapacity ?? null,
          fraction: ctx.finite(m.shieldCharge) && (m.shieldCapacity ?? view.rules.shieldCapacity) > 0 ?
            ctx.rounded(m.shieldCharge / (m.shieldCapacity ?? view.rules.shieldCapacity)) : null },
        arc: ctx.pick(mission, ["enabled", "mode", "heading", "width", "strategy", "schedule", "syncSystem"]),
        receivedBearing: latest?.bearing ?? null, coversReceivedBearing: covers,
        coverageMeaning: "Arc only, not guaranteed raised protection; sync-open opens for own pulses. Schedules/coverage-loss include open intervals.",
        owners: Object.fromEntries(["enabled", "mode", "heading", "width", "strategy", "schedule", "syncSystem"].filter(k => mission[k] !== undefined)
          .map(k => [k, deps.Commands.moduleOwner(ship, m, k, patch, view.time)])),
        responseIds: responses.filter(r => deps.Commands.responseWrites(ship, r, patch).some(w => w.moduleId === m.id) ||
          ["shield-low", "shield-draining", "coverage-loss", "sustained-cover"].includes(r.when)).map(r => r.id) };
    });
    const transitions = (ship.captain?.responseState || []).flatMap(state => {
      const audit = state.effectiveTransition;
      if (!audit) return [];
      const base = { record: "effective-transition", responseId: state.id, at: audit.at,
        firingGate: audit.firingGate, ...(audit.alert ? { alert: audit.alert } : {}) };
      return [...audit.modules.map(row => ({ ...base, ...row })),
        ...(audit.skipped || []).map(row => ({ ...base, skipped: row }))];
    });
    const records = effectiveSchedules(view, ship, { groups: [{ ...patch, shipIds: [ship.id] }] })
      .filter(r => ["response", "response-write", "restoration"].includes(r.record));
    return [{ record: "controller", ...defenceSummary(view, ship, command), validPresets: deps.CaptainOrders.reflexPresets(ship),
      status: patch.captain ? "staged-not-installed" : "installed", reviewSeconds: program?.reviewSeconds ?? 30,
      nextReview: "first own physical review for reserve/coverage/damage; beams within reviewSeconds; no model delay",
      lastDecisionAt: ship.captain?.lastDecision?.time ?? null,
      lastReviewAt: ship.captainReview?.time ?? null, nextReviewAt: null,
      nextReviewMeaning: "Exact next physical review epoch is not published; cadence is an upper bound, not a promised actuation time." }, ...transitions, ...banks, ...records];
  }
function effectiveSchedules(view, ship, command = {}) {
    command ??= {};
    const patch = command.groups?.find(g => g.shipIds?.includes(ship.id));
    const program = patch?.captain || ship.captain?.program;
    const states = new Map((patch?.captain ? [] : ship.captain?.responseState || []).map(r => [r.id, r]));
    const modules = (ship.inventory || []).map(m => {
      const mission = deps.Commands.moduleSettings(ship, m, patch), implicitSensor = m.type === "sensor" && !mission.schedule,
        schedule = mission.schedule || { period: 2, duty: 1, phase: 0 };
      if (!["shield", "laser", "sensor", "deceiver"].includes(m.type))
        return { moduleId: m.id, type: m.type, operational: m.hp > 0, owners: {}, schedule: null, phase: null, overrides: [] };
      const phase = ((view.time - (schedule.phase || 0)) % schedule.period + schedule.period) % schedule.period;
      const fields = ["schedule", "strategy", "enabled", "active", "mode", "heading", "width", "targetId", "syncSystem", "priority", "firePolicy"];
      const owners = Object.fromEntries(fields.filter(k => mission[k] !== undefined).map(k => {
        const owner = deps.Commands.moduleOwner(ship, m, k, patch, view.time);
        const baseline = m.type === "laser" ? { enabled: true, mode: "auto" } :
          m.type === "shield" ? { enabled: true, strategy: ship.inventory.some(m => m.type === "laser" && m.hp > 0) ? "sync-open" : "steady", syncSystem: "laser" } : {};
        return [k, { ...owner, ...(owner.kind === "commander" && program?.preset === "hold-station" &&
          owner.at === ship.captain?.installedAt && Object.hasOwn(baseline, k) && mission[k] === baseline[k] ?
          { source: "preset:hold-station (commander sealed baseline)" } : {}) }];
      }));
      const overrides = [...new Set(Object.values(owners).map(o => o.id).filter(Boolean))].flatMap(id => {
        const r = program?.responses?.find(r => r.id === id), state = states.get(id),
          option = program?.watch?.options?.find(o => o.id === id);
        if (state?.lastRevertedAt >= state?.lastFiredAt) return [];
        return [{ responseId: id, source: program?.entrySources?.[r ? "responses" : "options"]?.[id] || "captain-response",
          fields: Object.keys(owners).filter(k => owners[k].id === id),
          trigger: r ? { when: r.when, ...ctx.pick(r, ["shieldBelow", "shieldBasis", "secondsToEmpty", "coverageBelow", "contactBand"]) } :
            option ? option.precondition || { when: "watch choice", condition: option.chooseWhen.slice(0, 120) } : { when: "prior program; inspect officer history" },
          firedAt: state?.lastFiredAt ?? Object.values(owners).find(o => o.id === id)?.at ?? null, state: state?.state || "fired",
          ...(state ? { readiness: state.readiness, rearm: state.rearm, rearmProgress: state.rearmProgress } : {}),
          ends: r?.revert ? { afterSeconds: r.revert.afterSeconds, quiet: r.revert.quiet || "beams",
            ...ctx.pick(r.revert, ["shieldAtLeast", "shieldBasis"]), restores: r.revert.restore || "explicit recovery orders",
            earliestAt: ctx.finite(state?.lastFiredAt) ? state.lastFiredAt + r.revert.afterSeconds : null } :
            { when: "superseded by another order", rearmingDoesNotRestore: true } }];
      });
      const modelOwners = Object.entries(owners).filter(([, o]) => o.kind === "captain-response" && !o.id);
      if (modelOwners.length) overrides.push({ source: "captain-response", fields: modelOwners.map(([key]) => key),
        firedAt: modelOwners[0][1].at ?? null, trigger: { events: (ship.captain?.lastDecision?.triggers || []).slice(0, 4) },
        ends: { when: "superseded by another order" } });
      return { moduleId: m.id, type: m.type, operational: m.hp > 0, owners, schedule: implicitSensor ? null : schedule,
        phase: implicitSensor ? { seconds: null, onSchedule: null, mode: "engine default; explicit schedule not installed" } :
          { seconds: ctx.rounded(phase), onSchedule: schedule.duty >= 1 || schedule.duty > 0 && phase < schedule.period * schedule.duty - 1e-9,
          mode: mission.strategy === "steady" ? "steady (schedule ignored)" :
            ["sync-open", "sync-closed"].includes(mission.strategy) ? `${mission.strategy}:${mission.syncSystem || "laser"}` : "scheduled" },
        settings: ctx.pick(mission, fields.filter(k => k !== "schedule")), overrides };
    });
    const chunk = (base, fields) => {
      const chunks = [[]];
      for (const row of fields) {
        if (chunks.at(-1).length && ctx.bytes([...chunks.at(-1), row]) > 900) chunks.push([]);
        chunks.at(-1).push(row);
      }
      return chunks.map((fields, part) => ({ ...base, fields, ...(chunks.length > 1 ? { part: part + 1, parts: chunks.length } : {}) }));
    };
    const effects = (orders, prefix = "") => [
      ...Object.entries(orders?.flight || {}).map(([key, value]) => [`${prefix}flight.${key}`, value]),
      ...Object.entries(orders?.systems || {}).flatMap(([type, patch]) => Object.entries(patch).map(([key, value]) => [`${prefix}systems.${type}.${key}`, value])),
      ...Object.entries(orders?.moduleMissions || {}).flatMap(([id, patch]) => patch === null ? [[`${prefix}moduleMissions.${id}`, null]] :
        Object.entries(patch).map(([key, value]) => [`${prefix}moduleMissions.${id}.${key}`, value])),
      ...(orders?.resetModuleMissions ? [[`${prefix}resetModuleMissions`, orders.resetModuleMissions]] : []),
    ];
    const responses = (program?.responses || []).flatMap(r => {
      const state = states.get(r.id);
      const base = { record: "response", responseId: r.id, state: state?.state || "armed", readiness: state?.readiness || "armed",
        owner: program?.entrySources?.responses?.[r.id] || "reflex",
        status: patch?.captain ? "staged-not-installed" : "installed",
        ...ctx.pick(state, ["lastFiredAt", "lastRearmedAt", "lastRevertedAt", "coalesced", "damageProgress"]),
        trigger: ctx.pick(r, ["when", "minHpLoss", "shieldBelow", "shieldBasis", "secondsToEmpty", "coverageBelow", "pressureSeconds", "contactBand"]),
        rearm: state?.rearm || deps.CaptainOrders.rearmLabel(r),
        ...(state?.rearmProgress ? { rearmProgress: state.rearmProgress } : {}),
        ...(r.evasion ? { evasion: state?.evasion || r.evasion, recovery: {
          ...(r.evasion.return === false ? { restores: "no automatic return" } :
            { afterSeconds: r.evasion.duration, restores: "prior flight and clocks unless superseded" }),
          cooldown: r.evasion.cooldown, maxCount: r.evasion.maxCount } } : {}),
        ...(r.revert ? { recovery: { ...ctx.pick(r.revert, ["afterSeconds", "quiet", "shieldAtLeast", "shieldBasis"]),
          restores: r.revert.restore || "explicit recovery orders", owner: r.revert.restore === "pre-response" ?
            "recorded owners; restoration rows distinguish newer edits" : `response:${r.id}` } } : {}) };
      const evasionFields = r.evasion ? [["flight.mode", "burn"], ["flight.power", r.evasion.power], ["flight.duration", r.evasion.duration],
        ["flight.heading", `${r.evasion.direction === "away" ? "away from" : "±90° from"} fresh received beam bearing; else fresh delivered enemy ranged estimate`]] : [];
      return chunk(base, [...effects(r.orders), ...evasionFields, ...effects(r.revert?.orders, "recovery.")].map(([path, value]) =>
        ({ path, value: ctx.bytes(value) <= 700 ? value : { inspect: { kind: "officers", id: ship.id, facet: "policy" }, path } })));
    });
    const restoration = [...states.values()].flatMap(state => Object.entries(state.restoration?.modules || {}).flatMap(([moduleId, fields]) => {
      const m = ship.inventory.find(m => m.id === moduleId);
      if (!m) return [];
      return chunk({ record: "restoration", responseId: state.id, moduleId }, Object.entries(fields).map(([path, target]) => {
        const owner = deps.Commands.moduleOwner(ship, m, path, patch, view.time),
          current = deps.Commands.moduleSettings(ship, m, patch)?.[path];
        const held = JSON.stringify(current ?? null) === JSON.stringify(target.expectedValue) &&
          (JSON.stringify(owner ?? null) === JSON.stringify(target.expectedOwner) || owner && owner.kind !== "commander");
        return { path, value: ctx.bytes(target.value) <= 700 ? target.value :
          { inspect: { kind: "officers", id: ship.id, facet: "full" }, responseId: state.id, moduleId, field: path }, owner: target.owner,
          state: m.hp <= 0 ? "hardware-unavailable" : target.restorable && held ? "eligible-if-unchanged" : "keeps-current-field" };
      }));
    }));
    const audit = deps.Commands.responseAudit(ship, program, patch).flatMap(({ type, fields, ...row }) =>
      chunk({ record: "response-write", system: type, owner: program?.entrySources?.responses?.[row.responseId] || "reflex", ...row }, fields.map(field => ({ ...field,
        ...(ctx.bytes(field.value) > 700 ? { value: { inspect: { kind: "officers", id: ship.id, facet: "policy" }, field: field.path } } : {}) }))));
    return [...responses, ...audit, ...modules, ...restoration];
  }
function captainClocks(view, ship) {
    const cached = ship.captainClocks || ship.captain?.clocks;
    return cached?.at === view.time ? cached :
      deps.CaptainOrders.clocks(ship, view.time, ship.captain?.program || view.source.standingOrders,
        ctx.captainPolicyProbe(view, ship, ship.captain?.program || view.source.standingOrders).review, view.rules);
  }
const officerCurrentColumns = ["hull / module group / field", "owner now", "task / authored → effective → boundary",
    "armed trigger: readiness / next clock", "restore / return condition", "current-target fire gate",
    "latest applied write / recorded-result outcome", "delegated authority"];
function officerCurrentRows(view, ship, command = {}, boundary = null, moduleId = null, overview = false, resolveOverview = false) {
    if (ship.alive === false || ship.inventory && !ship.inventory.some(m => m.hp > 0)) return [];
    const program = ship.captain?.program || view.source.standingOrders, clocks = captainClocks(view, ship);
    const { packet, review } = ctx.captainPolicyProbe(view, ship, program);
    const readiness = new Map(deps.Reflexes.rehearsal(program, packet, review, deps.CaptainOrders).map(r => [r.id, r]));
    const responses = program?.responses || [], scopes = new Map(responses.map(r => [r.id, deps.Commands.responseScope(r, ship)]));
    const recordedOutcome = matches => {
      const entry = ((ship.captain?.trace || ship.captainTrace)?.entries || []).filter(e =>
        e.stage && e.at <= view.time && ["applied", "dropped"].includes(e.status) && e.stage.fields?.some(matches))
        .sort((a, b) => b.at - a.at)[0];
      return entry ? { ...ctx.pick(entry.stage, ["status", "decisionAt", "applyAt", "outcomeAt", "reason", "trigger"]),
        sourceProgramRevision: entry.stage.expectedRevisions?.captain ?? null, applied: entry.status === "applied" } : null;
    };
    const label = o => `${o?.kind || "commander"}${o?.id ? `:${o.id}` : ""}${ctx.finite(o?.at) ? `@${o.at}` : ""}`;
    const aperture = new Map(ctx.sensorApertures(view, ship).map(a => [a.moduleId, a]));
    const sensorGroup = m => (ship.effectiveSensors || ship.systems?.sensor?.groups || [])
      .find(g => g.moduleIds?.includes(m.id)) || {};
    const captureClock = m => clocks.capture.find(c => c.moduleId === m.id) ||
      clocks.capture.find(c => c.moduleId === null && c.bodyId === (m.captureState?.flight?.bodyId || deps.Commands.moduleSettings(ship, m).bodyId));
    const compact = (items, reference = "officers policy-detail") => {
      const shown = [];
      for (const item of items) {
        if (ctx.bytes(shown.concat(item).join("; ")) > 650) break;
        shown.push(item);
      }
      return shown.join("; ") + (shown.length < items.length ? `; +${items.length - shown.length} entries (${reference})` : "");
    };
    const fire = ctx.operational(ship, "laser") ? ctx.engagementMatrix(view, ship).rows : [];
    const groups = new Map();
    for (const m of ship.inventory || []) if (m.hp > 0) {
      const settings = deps.Commands.moduleSettings(ship, m), owners = Object.fromEntries(Object.keys(settings)
        .map(field => [field, label(deps.Commands.moduleOwner(ship, m, field, null, view.time))]));
      const a = aperture.get(m.id), effective = a && { ...ctx.pick(a, ["mode", "status", "heading", "width", "cue"]),
        duty: sensorGroup(m).schedule?.duty ?? settings.schedule?.duty };
      const key = JSON.stringify([m.type, settings, owners, effective, m.actuationGroup, m.nextFire,
        m.type === "capture" ? captureClock(m) : null]);
      if (!groups.has(key)) groups.set(key, { type: m.type, settings, owners, modules: [] });
      groups.get(key).modules.push(m);
    }
    const rows = [];
    const add = (name, owners, now, modules, flight = false) => {
      const relevant = responses.filter(r => [...scopes.get(r.id)].some(([field, scope]) =>
        flight ? field === "flight" : scope.moduleIds.size && modules.some(m => scope.moduleIds.has(m.id))));
      const trigger = relevant.map(r => {
        const state = readiness.get(r.id), clock = clocks.responses.find(c => c.responseId === r.id);
        const next = [clock?.cooldownEndsAt, clock?.cueEndsAt, clock?.restoration?.notBeforeAt,
          clock?.restoration?.nextCheckAt].filter(t => ctx.finite(t) && t > view.time).sort((a, b) => a - b)[0];
        const periodic = ctx.finite(clock?.evaluatedAt) && ctx.finite(program?.reviewSeconds) ?
          Math.max(view.time, clock.evaluatedAt + program.reviewSeconds) : null;
        const c = r.payloadDefense, condition = c ? `${c.band}${c.requireBands?.length ? "+" + c.requireBands.join("+") : ""}≥${c.minConfidence};` +
          `closing≥${c.minClosingKmS}km/s,R≤${c.rangeKm}km,TCA≤${c.ttcaSeconds}s,miss≤${c.missKm}km,age≤${c.maxAgeSeconds}s` :
          r.ranging ? `fresh received bearing${r.ranging.reacquire !== false ? " or lost cue; widen/search" : ""}` : r.when === "damage" ? `own ΔHP${ctx.finite(r.minHpLoss) && r.minHpLoss > 0 ? "≥" + r.minHpLoss : ">0"}` :
          r.when === "shield-low" ? `${r.shieldBasis || "aggregate"} shield<${r.shieldBelow}` :
          r.when === "incoming-beams" ? "new delivered beam" : r.when;
        const runtime = ship.captain?.responseState?.find(row => row.id === r.id)?.runtime || review.responses?.[r.id];
        const last = runtime?.lastAttempt || runtime?.lastSkip;
        const permission = flight ? deps.CaptainOrders.departurePermission(program, r, ship) : null;
        return `${r.id}:${condition} ${state?.wouldFire ? "predicate-ready" : state?.reason || (state?.met === false ? "not-met" : "armed")}` +
          `; fires=${runtime?.count ?? (ctx.finite(runtime?.at) ? "≥1" : 0)}, last fire@${runtime?.at ?? "none"}; rearm=${runtime?.schemaSuspension || runtime?.strikeSuspension ? "suspended" : runtime?.rearmPending || runtime?.depletionMet || state?.reason === "rearm-pending" ? "pending" : "ready"}` +
          (runtime?.schemaSuspension ? `; ${runtime.schemaSuspension.code} (${runtime.schemaSuspension.issues[0]?.field}); replace corrected program` : "") +
          (r.depletion ? `; window=${r.depletion.windowSeconds}s, fire≥${r.depletion.minReceipts}/${r.depletion.minFireSeconds}s, losses≥${r.depletion.moduleLosses ?? "off"} OR ${r.depletion.shieldBasis} shield≤${r.depletion.shieldBelow ?? "off"}; threshold clears before rearm` : "") +
          (last ? `; last gate@${last.at}:${last.reason}${last.field ? ` (${last.field} actual=${last.actual ?? "unknown"},limit=${last.limit ?? "unknown"})` : ""}` : "") +
          (r.orders?.flight?.mode === "strike" || r.launch ? `; strike ${deps.CaptainOrders.strikePolicy(r).binding},${deps.CaptainOrders.strikePolicy(r).rebind}; bound=${runtime?.boundContactId ?? "not-fired"}` +
            `; failed admissions=${runtime?.strikeFailures ?? 0}/${deps.CaptainOrders.strikePolicy(r).maxFailures}` +
            (runtime?.strikeSuspension ? `; SUSPENDED ${runtime.strikeSuspension.code}; standing flight retained; replace program to reset` : "") : "") +
          (permission ? `; departure=${permission.allowed ? "permitted" : "blocked"} (${permission.source}${permission.required ? ", required" : ", not required"})` : "") + " / " +
          (ctx.finite(next) ? `gate@${next}` : ctx.finite(periodic) ? `periodic eligibility@${periodic}; events may be earlier` : "event-gated; clock unknown");
      });
      const restore = relevant.map(r => {
        const ret = r.payloadDefense?.return || r.escape?.return || r.cover?.return;
        const spec = deps.CaptainOrders.returnSpec(ret), clock = clocks.responses.find(c => c.responseId === r.id);
        const failure = (ship.captain?.responseState?.find(row => row.id === r.id)?.runtime || review.responses?.[r.id])?.restorationFailure;
        return `${r.id}:` + (failure ? `restore-blocked@${failure.at} ${failure.issues[0]?.code}; valid standing search retained; retask explicitly` :
          spec ? `quiet ${spec.quietSeconds}s${spec.shieldAtLeast !== undefined ? ` + shield≥${spec.shieldAtLeast}` : ""}; ` +
          `burn end@${clock?.burnEndsAt ?? "not-departed"}; forced return check ${ctx.finite(clock?.forceReturnAt) ? "@" + clock.forceReturnAt : "after " + spec.maxAwaySeconds + "s"}; ` +
          `${clock?.forecastRegainKind === "saved-flight-restoration" ? "saved-flight restoration" : "objective regain"} forecast@${clock?.forecastRegainAt ?? "unknown"}` +
          (spec.returnBy !== undefined ? `; objective deadline@${spec.returnBy}` : "") +
          (Object.keys(deps.CaptainOrders.returnLimits(spec)).length ? `; limits ${Object.entries(deps.CaptainOrders.returnLimits(spec)).map(([key, value]) => `${key}=${value}`).join(",")}` : "") +
          "; saved flight/clocks; newer flight cancels" : deps.Reflexes.cueKinds.includes(deps.Reflexes.kind(r)) ?
          `quiet after ${r[deps.Reflexes.kind(r)].duration ?? r[deps.Reflexes.kind(r)].evadeSeconds ?? "bounded"}s; exact prior fields if still owned` :
          r.evasion ? "burn ends; saved flight/clocks" : r.revert ? `${r.revert.afterSeconds}s ${r.revert.quiet || "received-fire"} quiet` +
            (r.revert.shieldAtLeast !== undefined ? ` + ${r.revert.shieldBasis || "aggregate"} shield≥${r.revert.shieldAtLeast}` : "") +
            "; prior fields if still owned" : "until replaced");
      });
      const battery = modules.some(m => m.type === "laser") ? fire.filter(f => modules.some(m => f.moduleIds.includes(m.id))) : [];
      const targets = battery.filter(f => f.intent.mode === "track" || f.evidence.rangedFresh ||
        f.current.status === "eligible" || !f.resolution.localId);
      const target = targets.map(f => `${f.resolution.localId || f.intent.requestedId || "no-delivered-target"}:${f.current.status}` +
        (f.current.reasons.length ? `(${f.current.reasons.join(",")})` : ""));
      const other = battery.length - targets.length;
      const written = ((ship.captain?.trace || ship.captainTrace)?.entries || []).filter(e =>
        ["applied", "restored", "resumed"].includes(e.status) &&
        (e.programRevision === undefined || e.programRevision === ship.captain?.revision) &&
        e.changes?.some(c => flight ? c.field === "flight" : modules.some(m => c.field.startsWith(`modules.${m.id}.`)) ||
          c.field.startsWith(`systems.${modules[0]?.type}.`))).sort((a, b) => b.at - a.at)[0];
      const writes = written?.changes?.filter(c => flight ? c.field === "flight" : modules.some(m =>
        c.field.startsWith(`modules.${m.id}.`)) || c.field.startsWith(`systems.${modules[0]?.type}.`)).map(c =>
        `${c.field}: ${JSON.stringify(c.before?.value ?? null)}→${JSON.stringify(c.after?.value ?? null)}`);
      const outcome = recordedOutcome(path => flight ? path === "flight" : modules.some(m =>
        path.startsWith(`modules.${m.id}.`) || path.startsWith(`systems.${m.type}.`)));
      const authority = program?.authority;
      rows.push([`${ship.name || ship.id} (${ship.id}) / ${name}`, owners, now,
        trigger.length ? compact(trigger) : program?.watch ? "watch: delivered wake predicates; inspect policy" : "none",
        restore.length ? compact(restore) : "none",
        (compact(target, "ship fire-control matrix") || (battery.length ? "no fresh ranged target" : "—")) +
          (other ? `; +${other} aged/bearing candidates (ship fire-control matrix)` : ""),
        (written ? `${written.id}@${written.at} ${written.status}; ${compact(writes, "officers trace")}` +
          (written.omittedChanges ? `; +${written.omittedChanges} unretained change details` : "") : "no retained applied field-write details") +
          (outcome ? `; recorded result ${outcome.status}@${outcome.outcomeAt}, decided@${outcome.decisionAt}, scheduled@${outcome.applyAt}` +
            (outcome.reason ? ` (${outcome.reason}; no candidate write)` : "") : ""),
        `${program?.authoritySource || "unspecified"}; ` + (flight ? `flight=[${authority?.flightModes?.join(",") || "none"}]` :
          `${modules[0]?.type}: ${authority?.systems?.includes(modules[0]?.type) ? "delegated" : "not delegated"}; ` +
          `module fields: ${authority?.moduleMissions && (!authority.moduleSystems ||
            authority.moduleSystems.includes(modules[0]?.type)) ? "delegated" : "not delegated"}`)]);
    };
    const topology = ship.captain?.topologyAuthority;
    add("flight", label(ship.flightOwner), `${ship.flight?.mode || "coast"}${ctx.active(ship).bodyId ? " " + ctx.active(ship).bodyId : ""}` +
      `; permission=${program?.authoritySource || "unspecified"} [${program?.authority?.flightModes?.join(",") || "none"}]` +
      (topology ? `; hardware-ineligible modes=${topology.removedModes?.join(",") || "none"}, entries=${topology.removedEntries?.map(r => r.id).join(",") || "none"}; authored orders retained` +
        (topology.inheritedFlightPermission === false ? "; no parent departure permission inherited" : "") : "") +
      (ctx.finite(clocks.flight.deadlineAt) ? `; deadline@${clocks.flight.deadlineAt}` : "") +
      (program?.authority?.evasion ? `; evasion: burn≤${program.authority.evasion.maxBurnSeconds}s/${program.authority.evasion.maxPower}×, ` +
        `away≤${program.authority.evasion.maxAwaySeconds}s, coupling loss≤${program.authority.evasion.maxCouplingLossSeconds}s, ` +
        `completion delay≤${program.authority.evasion.maxObjectiveDelaySeconds}s (forecast admission)` : ""), [], true);
    for (const { type, settings: s, owners, modules } of groups.values()) {
      const kinds = new Set(Object.values(owners)), owner = type === "drive" ? label(ship.flightOwner) :
        kinds.size <= 1 ? [...kinds][0] || "commander" : compact(Object.entries(owners).map(([field, o]) => `${field}=${o}`), "officers full");
      const a = aperture.get(modules[0].id);
      const capture = type === "capture" && captureClock(modules[0]);
      let now = type === "sensor" ? `${a?.status || "unknown"} ${a?.mode || s.mode}; ` +
        `aperture=${a?.width ?? "unknown"}rad @${a?.heading ?? "unknown"}; duty=${sensorGroup(modules[0]).schedule?.duty ?? s.schedule?.duty ?? "default"}` +
        (a?.groupId ? `; group=${a.groupId} (overrides hull fields)` : "") +
        (a?.cue ? `; cue=${a.cue}` : "") :
        type === "capture" ? `${s.mode || modules[0].captureState?.flight?.mode || "idle"} ${s.bodyId || modules[0].captureState?.flight?.bodyId || ""}` +
          (capture ? `; excavation ${capture.excavation ?? "unknown"}/${capture.requiredExcavation ?? "unknown"}s; ` +
            `coupling ${capture.coupling ?? "unknown"}/${capture.requiredCoupling ?? "unknown"}s` +
            (ctx.finite(capture.earliestCompletionAt) ? `; finish≥${capture.earliestCompletionAt} (eligible/uncontested)` : "") : "") :
        type === "laser" ? `${s.enabled === false ? "disabled" : s.mode || "auto"}; ${s.firePolicy || "standard"}; ` +
          `age authored=${ship.captain?.fleetDirective?.systems?.laser?.maxEvidenceAge ?? ship.systems?.laser?.maxEvidenceAge ?? s.maxEvidenceAge ?? "none"}s, ` +
          `effective=${s.firePolicy === "eliminate" ? s.maxEvidenceAge ?? "none" : Math.min(s.maxEvidenceAge ?? Infinity, 8)}s; nextFire@${modules[0].nextFire ?? "unknown"}` :
        type === "shield" ? `${s.enabled === false ? "disabled" : s.strategy || "steady"} ${s.mode || "unknown"}; width=${s.width ?? "unknown"}rad` :
        type === "drive" ? `rated acceleration=${ship.acceleration ?? "unknown"}km/s²` : s.mode || "installed";
      const differences = deps.Commands.settingEffects(ship, modules[0]).map(e =>
        `${e.authoredScope || "hull"}-authored ${e.field}=${JSON.stringify(e.authored)}→${JSON.stringify(e.effective)} (${label(e.owner)})`);
      if (differences.length) now += "; " + compact(differences, "officers schedules");
      if (type === "laser") now += s.firePolicy === "eliminate" ?
        `; expected-hit floor >0 with positive harm; eliminate bypasses standard floor (${label(deps.Commands.moduleOwner(ship, modules[0], "firePolicy", null, view.time))})` :
        `; expected-hit floor ≥${view.rules.combat?.hitThreshold ?? "unknown"} (standard rule)`;
      add(`${type} ${modules[0].id} ×${modules.length}`, owner, now, modules);
    }
    const nextOwn = boundary?.own || view.own, nextModules = new Map(nextOwn.flatMap(s =>
      (s.inventory || []).map(m => [m.id, { ship: s, module: m }])));
    const fieldRows = new Map(), directive = ship.captain?.fleetDirective, nextApertures = new Map();
    const pending = ship.captain?.pending, candidate = pending?.orders;
    const candidateWindows = candidate?.systems?.sensor ? new Map(ctx.sensorApertures(view, ship,
      { groups: [{ shipIds: [ship.id], ...candidate }] }).map(a => [a.moduleId, a])) : aperture;
    const candidateState = pending?.state || { status: "unassessed", reason: "source-revision-pins-unavailable" };
    if (pending) rows[0][2] += `; recorded captain candidate (${candidateState.status})@${pending.entry?.time ?? "unknown"}→apply@${pending.applyAt}` +
      (candidateState.reason ? `; ${candidateState.reason}` : "; unchanged source revisions required; not installed") +
      (candidate?.flight ? `; candidate flight=${candidate.flight.mode}` : "");
    const nextWindow = (s, m, patch) => {
      if (!nextApertures.has(s.id)) nextApertures.set(s.id, new Map(ctx.sensorApertures(view, s,
        patch?.systems?.sensor ? { groups: [{ shipIds: [s.id], systems: patch.systems }] } : {})
        .map(a => [a.moduleId, a])));
      return nextApertures.get(s.id).get(m.id);
    };
    const labelValue = v => v === undefined ? null : v;
    const effective = (module, settings, field, window) => module.type === "sensor" && ["heading", "width"].includes(field) ?
      labelValue(window?.[field]) : field === "expectedHitFloor" ?
      { policy: settings.firePolicy || "standard", probability: settings.firePolicy === "eliminate" ? 0 : view.rules.combat?.hitThreshold ?? null,
        comparison: settings.firePolicy === "eliminate" ? ">" : ">=", positiveCaptureRequired: true,
        standardThresholdBypassed: settings.firePolicy === "eliminate" } :
      module.type === "laser" && field === "maxEvidenceAge" && settings.firePolicy !== "eliminate" ?
        Math.min(settings.maxEvidenceAge ?? Infinity, 8) : labelValue(settings[field]);
    const fieldOwner = (s, m, settings, field, patch = null) => field === "expectedHitFloor" ?
      { kind: "rule", id: settings.firePolicy === "eliminate" ? "positive-estimated-harm" : "standard-fire-hit-threshold",
        policyOwner: deps.Commands.moduleOwner(s, m, "firePolicy", patch, view.time) } :
      m.type === "laser" && field === "maxEvidenceAge" && settings.firePolicy !== "eliminate" &&
        (settings.maxEvidenceAge ?? Infinity) > 8 ? { kind: "rule", id: "standard-fire-age",
          authoredOwner: deps.Commands.moduleOwner(s, m, field, patch, view.time) } :
        deps.Commands.moduleOwner(s, m, field, patch, view.time);
    const relevantTo = (r, m, field) => [...scopes.get(r.id)].some(([path, scope]) =>
      scope.moduleIds.has(m.id) && (path === `${m.type}.${field === "expectedHitFloor" ? "firePolicy" : field}` || path === `${m.type}.override` ||
        path === `${m.type}.groups`));
    for (const m of (ship.inventory || []).filter(m => m.hp > 0 && (!moduleId || m.id === moduleId))) {
      const now = deps.Commands.moduleSettings(ship, m), destination = nextModules.get(m.id);
      const nextShip = destination?.ship, nextModule = destination?.module;
      const patch = nextShip ? defencePatch(nextShip, command) : null;
      const next = nextModule ? deps.Commands.moduleSettings(nextShip, nextModule, patch) : null;
      const window = m.type === "sensor" ? aperture.get(m.id) : null;
      const nextAperture = next && m.type === "sensor" ? nextWindow(nextShip, nextModule, patch) : null;
      const nextProgram = nextShip && ctx.stagedProgram(nextShip, (command.groups || []).filter(g => g.shipIds?.includes(nextShip.id)));
      const authoredShip = { ...ship, systems: directive?.systems || ship.systems };
      const authoredModule = { ...m, mission: directive ? directive.moduleMissions?.[m.id] : m.mission };
      const authored = deps.Commands.moduleSettings(authoredShip, authoredModule);
      const fields = new Set([...Object.keys(authored), ...Object.keys(now), ...Object.keys(next || {})]);
      if (m.type === "laser") { fields.add("maxEvidenceAge"); fields.add("expectedHitFloor"); }
      for (const field of fields) {
        if (["id", "name", "moduleIds", "groups"].includes(field)) continue;
        const currentOwner = fieldOwner(ship, m, now, field), nextOwner = next ?
          fieldOwner(nextShip, nextModule, next, field, patch) : null;
        const transferred = nextShip?.id !== ship.id;
        const staged = [nextOwner?.status, nextOwner?.policyOwner?.status, nextOwner?.authoredOwner?.status].includes("staged-not-installed") || transferred ||
          nextOwner?.source === "topology" && command.reconfigure?.length;
        const changed = JSON.stringify(now[field]) !== JSON.stringify(next?.[field]) ||
          JSON.stringify(effective(m, now, field, window)) !== JSON.stringify(next && effective(nextModule, next, field, nextAperture));
        const action = !next ? "removed" : transferred ? "transfer" : staged ?
          patch?.resetModuleMissions?.includes(m.type) || patch?.moduleMissions?.[m.id] === null ? "reset-override" :
            changed ? "replace" : "reassert" : "retain";
        const relevant = responses.filter(r => relevantTo(r, m, field));
        const held = relevant.find(r => r.id === currentOwner.id || r.id === currentOwner.authoredOwner?.id ||
          field === "expectedHitFloor" && r.id === currentOwner.policyOwner?.id);
        const runtime = held && (ship.captain?.responseState?.find(row => row.id === held.id)?.runtime || review.responses?.[held.id]);
        const clock = held && clocks.responses.find(row => row.responseId === held.id);
        const restore = held ? held.revert || held.ranging ? {
          responseId: held.id, condition: held.revert ? {
            quietSeconds: held.revert.afterSeconds, quiet: held.revert.quiet || "beams",
            ...(held.revert.shieldAtLeast === undefined ? {} : { shieldAtLeast: held.revert.shieldAtLeast, shieldBasis: held.revert.shieldBasis || "aggregate" }) } :
            { durationSeconds: held.ranging.duration, notBeforeAt: clock?.cueEndsAt ?? null },
          ...(runtime?.restorationFailure ? { status: "restore-blocked", failure: runtime.restorationFailure } : {}),
          onlyIfStillOwned: true, boundaryEffect: patch?.captain !== undefined ? "program replacement cancels prior restoration" :
            staged ? "new field owner supersedes prior restoration" : "retained" } :
          { responseId: held.id, condition: "until replaced" } : null;
        const write = ((ship.captain?.trace || ship.captainTrace)?.entries || []).filter(e =>
          ["applied", "restored", "resumed"].includes(e.status) &&
          (e.programRevision === undefined || e.programRevision === ship.captain?.revision) &&
          e.changes?.some(c => c.field === `modules.${m.id}.${field}` || c.field === `systems.${m.type}.${field}`))
          .sort((a, b) => b.at - a.at)[0];
        const triggerState = r => {
          const state = ship.captain?.responseState?.find(row => row.id === r.id)?.runtime || review.responses?.[r.id];
          const c = clocks.responses.find(row => row.responseId === r.id);
          return { id: r.id, when: r.when, lastFireAt: state?.at ?? null,
            rearm: state?.schemaSuspension ? "schema-suspended" : state?.strikeSuspension ? "strike-suspended" :
              state?.rearmPending || state?.depletionMet ? "pending" : "ready",
            ...(state?.schemaSuspension || state?.strikeSuspension ? { suspension: state.schemaSuspension || state.strikeSuspension } : {}),
            ...(r.depletion ? { thresholds: r.depletion, observedGate: readiness.get(r.id)?.value,
              restoration: "saved flight/clocks after bounded burn; threshold must clear before another episode" } : {}),
            cooldownEndsAt: c?.cooldownEndsAt ?? null,
            lastAttempt: state?.lastAttempt || state?.lastSkip ? ctx.pick(state.lastAttempt || state.lastSkip,
              ["at", "reason", "field", "actual", "limit"]) : null };
        };
        const boundaryTriggers = (nextProgram?.responses || []).filter(r => [...deps.Commands.responseScope(r, nextShip)].some(([path, scope]) =>
          scope.moduleIds.has(m.id) && [ `${m.type}.${field === "expectedHitFloor" ? "firePolicy" : field}`, `${m.type}.override`, `${m.type}.groups` ].includes(path)));
        const pendingField = candidate && (Object.hasOwn(candidate.moduleMissions?.[m.id] || {}, field === "expectedHitFloor" ? "firePolicy" : field) ||
          Object.hasOwn(candidate.systems?.[m.type] || {}, field === "expectedHitFloor" ? "firePolicy" : field) ||
          candidate.systems?.[m.type]?.groups?.some(g => g.moduleIds?.includes(m.id)));
        const candidateSettings = pendingField && deps.Commands.moduleSettings(ship, m, candidate);
        const outcome = recordedOutcome(path => path === `modules.${m.id}.${field === "expectedHitFloor" ? "firePolicy" : field}` ||
          path === `systems.${m.type}.${field === "expectedHitFloor" ? "firePolicy" : field}` ||
          path === `systems.${m.type}.groups`);
        const row = ["", currentOwner, { authored: field === "expectedHitFloor" ? authored.firePolicy || "standard" : labelValue(authored[field]),
          authoredScope: directive?.moduleMissions?.[m.id] ? "module" : "hull", effective: effective(m, now, field, window),
          stored: labelValue(now[field]),
          ...(pendingField ? { recordedCaptainCandidate: { ...candidateState,
            decisionAt: pending.entry?.time ?? null, applyAt: pending.applyAt,
            owner: { kind: "captain-response", status: "candidate-not-installed" },
            stored: labelValue(candidateSettings[field]),
            effective: effective(m, candidateSettings, field, candidateWindows.get(m.id)),
            trigger: pending.entry?.stage?.trigger || [],
            applicationCondition: "Exact source commander/program/flight/hardware/topology/authority revisions still match; normal authority, physical and safety validation must pass.",
            restoration: "No installed owner to restore if superseded; entire result rejects, not only conflicting fields." } } : {}),
          nextBoundary: boundary?.error ? { status: "unavailable", ...boundary.error } : {
            status: command.groups?.length || command.reconfigure?.length ? "pending-commands-not-installed" : "unchanged",
            shipId: nextShip?.id ?? null, authored: next ? labelValue(field === "expectedHitFloor" ? next.firePolicy || "standard" : next[field]) : null,
            effective: next ? effective(nextModule, next, field, nextAperture) : null,
            owner: nextOwner && { ...nextOwner, ...(staged ? { status: "staged-not-installed" } : {}) }, action } },
          { installed: relevant.slice(0, 3).map(triggerState),
            omittedTriggers: Math.max(0, relevant.length - 3), lastFireAt: runtime?.at ?? null,
            nextBoundaryTriggers: boundaryTriggers.slice(0, 3).map(r => ({ id: r.id, when: r.when })),
            omittedBoundaryTriggers: Math.max(0, boundaryTriggers.length - 3),
            lastAttempt: runtime?.lastAttempt || runtime?.lastSkip ? ctx.pick(runtime.lastAttempt || runtime.lastSkip,
              ["at", "reason", "field", "actual", "limit"]) : null },
          restore, field === "expectedHitFloor" ? "Probability floor is a rule selected by firePolicy, not a configurable captain threshold." : null,
          write || outcome ? { ...(write ? { responseId: write.id, at: write.at, status: write.status } : {}),
            ...(outcome ? { latestRecordedApplication: outcome } : {}) } : null,
          { source: program?.authoritySource || "unspecified", system: program?.authority?.systems?.includes(m.type),
            moduleFields: program?.authority?.moduleMissions,
            nextSource: nextProgram?.authoritySource || null, nextSystem: nextProgram?.authority?.systems?.includes(m.type),
            nextModuleFields: nextProgram?.authority?.moduleMissions }];
        const key = JSON.stringify([m.type, field, row.slice(1)]);
        if (!fieldRows.has(key)) fieldRows.set(key, { type: m.type, field, modules: [], row });
        fieldRows.get(key).modules.push(m.id);
      }
    }
    for (const { type, field, modules, row } of fieldRows.values()) {
      row[0] = `${ship.name || ship.id} (${ship.id}) / field ${type}.${field} [${modules.slice(0, 4).join(",")}]; modules=${modules.length}` +
        (modules.length > 4 ? ` (+${modules.length - 4}; inspect current with id=physical module ID)` : "");
      rows.push(row);
    }
    const nextHull = nextOwn.find(s => s.id === ship.id && s.alive !== false && s.inventory?.some(m => m.hp > 0));
    const authored = command.groups?.some(group => group.shipIds?.includes(ship.id)) ? defencePatch(nextHull || ship, command) : undefined;
    const nextProgram = nextHull && ctx.stagedProgram(nextHull, (command.groups || []).filter(g => g.shipIds?.includes(ship.id)));
    const staged = JSON.stringify(nextProgram) !== JSON.stringify(program);
    const nextPolicy = nextProgram && (resolveOverview || staged || authored || command.reconfigure?.length) ?
      ctx.captainPolicyProbe(view, nextHull, nextProgram, authored, command, nextOwn, boundary?.unavailable) : null;
    const patch = (nextPolicy ? nextPolicy.patch : authored) || {};
    if (command.groups?.length || command.reconfigure?.length) {
      rows[0][2] += `; pending flight=${patch.flight?.mode || nextHull?.flight?.mode || ship.flight?.mode || "coast"} (${patch.flight ? "commander draft; not installed" : "retained/topology projected"})`;
      rows[0][7] += `; boundary authority=${nextProgram?.authoritySource || program?.authoritySource || "unspecified"} [${nextProgram?.authority?.flightModes?.join(",") || "none"}]; future trigger writes are conditional`;
    }
    if (!(ship.inventory || []).some(m => m.hp > 0 && m.type === "drive" && !m.payloadId)) {
      rows[0][7] += "; no-live-drive: neither delegated flight nor mandatory terrain safety can create thrust";
      if (boundary && ship.layer === 0 && deps.hooks.system) {
        const S = deps.hooks.system;
        const hazard = S.Captains.hazardPreview(packet, program, review, ship, S.continuingGuidance(ship));
        rows.push([`${ship.name || ship.id} (${ship.id}) / hazard no-live-drive`, "mandatory-core-safety",
          hazard.surface, { lossNow: hazard.lossNow, movement: hazard.movement }, hazard.surface.objectiveCost || null,
          null, null, "Changing permissions cannot restore propulsion; prepare a safe coast before complete loss."]);
      }
    }
    const selected = moduleId ? rows.filter(row => row === rows[0] || row[0].includes("/ field ")) : rows;
    if (!moduleId) selected.unshift(...[...readiness.values()].filter(r => r.recovery).map(r =>
      [`${ship.name || ship.id} (${ship.id}) / ${r.id} GATE RECOVERY`, "installed response", null,
        { gate: r.reason, recovery: r.recovery }, null, null, null, null]));
    if (overview) {
      const bounded = (items, budget) => {
        const shown = [];
        for (const item of items) {
          if (ctx.bytes([...shown, item]) > budget) break;
          shown.push(item);
        }
        return { rows: shown, total: items.length, omitted: items.length - shown.length };
      };
      const ownership = new Map();
      for (const m of (ship.inventory || []).filter(m => m.hp > 0)) {
        const settings = deps.Commands.moduleSettings(ship, m);
        const fields = Object.fromEntries(Object.keys(settings).filter(k => !["groups", "id", "moduleIds", "name"].includes(k))
          .map(k => [k, label(deps.Commands.moduleOwner(ship, m, k, null, view.time))]));
        const labels = [...new Set(Object.values(fields))];
        const owner = m.type === "drive" ? label(ship.flightOwner) : labels.length === 1 ? labels[0] : Object.fromEntries(labels.map(label =>
          [label, Object.keys(fields).filter(field => fields[field] === label)]));
        const key = JSON.stringify([m.type, owner]);
        if (!ownership.has(key)) ownership.set(key, { type: m.type, owner, modules: [] });
        ownership.get(key).modules.push(m.id);
      }
      let forecast;
      if (resolveOverview && nextPolicy)
        forecast = ctx.officerFlightForecast(nextHull, nextProgram, nextPolicy);
      const priority = ({ type, field, modules, row }) =>
        Object.hasOwn(patch.systems?.[type] || {}, field) || modules.some(id =>
          Object.hasOwn(patch.moduleMissions?.[id] || {}, field)) ? 3 :
          row[2].recordedCaptainCandidate ? 2 : row[2].nextBoundary.action !== "retain" ? 1 : 0;
      const diffs = [...fieldRows.values()].filter(({ row }) =>
        JSON.stringify(row[2].authored) !== JSON.stringify(row[2].effective) ||
        row[2].nextBoundary.action !== "retain" || row[2].recordedCaptainCandidate)
        .sort((a, b) => priority(b) - priority(a));
      const native = ctx.sensorApertures(view, ship, command).filter(a => {
        const m = ship.inventory.find(m => m.id === a.moduleId);
        return deps.Commands.moduleSettings(ship, m, patch).mode === "auto";
      });
      const boundaryReadiness = nextPolicy && (nextPolicy.patch || command.reconfigure?.length) ? new Map(deps.Reflexes.rehearsal(nextProgram,
        nextPolicy.packet, nextPolicy.review, deps.CaptainOrders).map(r => [r.id, r])) : readiness;
      const overviewRow = [`${ship.name || ship.id} (${ship.id}) / EFFECTIVE ORDER DIFF`,
        { flight: label(ship.flightOwner), physical: bounded([...ownership.values()].map(g => ({
          type: g.type, modules: g.modules.slice(0, 4), count: g.modules.length, owner: g.owner })), 360) },
        { flight: { now: ship.flight?.mode || "coast", boundary: patch.flight?.mode || "retain" },
          diff: bounded(diffs.map(({ type, field, modules, row }) => ({
            field: `${type}.${field}`, modules: modules.slice(0, 2), count: modules.length,
            authored: row[2].authored, effective: row[2].effective, owner: row[1],
            next: ctx.pick(row[2].nextBoundary, ["shipId", "effective", "owner", "action"]),
            ...(row[2].recordedCaptainCandidate ? { candidate: ctx.pick(row[2].recordedCaptainCandidate,
              ["status", "decisionAt", "applyAt"]) } : {}) })), 540),
          nativeAuto: { modules: native.map(a => a.moduleId).slice(0, 4), count: native.length,
            law: "Native receiver-local cue can narrow auto; removing captain ranging does not disable auto. mode:fixed disables it." } },
        bounded((nextProgram?.responses || []).map(r => {
          const state = boundaryReadiness.get(r.id), preview = forecast?.reflexes.find(p => p.id === r.id);
          const runtime = !staged && review.responses?.[r.id] || {}, clock = !staged && clocks.responses.find(c => c.responseId === r.id);
          return { id: r.id, when: r.when, predicateNow: state?.reason || (state?.met ? "met" : "not-met"),
            ...(staged ? { state: "staged-not-installed; new response counters" } : {}),
            ...(state?.threshold ? { threshold: state.threshold } : {}),
            admissionNow: preview?.departurePreview?.return?.reason || preview?.departurePreview?.reason || preview?.escape?.reason || preview?.escape?.status ||
              (r.orders?.flight || r.escape || r.evasion || r.cover?.withdrawal || r.payloadDefense?.evade ||
                r.protectedTerminal?.allowFlightChange || r.laneClearance ? "physical gate rechecked at trigger" : "system writes only"),
            fires: runtime.count ?? 0,
            remaining: state?.remaining ?? null,
            maxCount: r.rearm?.maxCount ?? r.evasion?.maxCount ?? r.payloadDefense?.maxCount ?? r.protectedTerminal?.maxCount ?? null,
            cooldownSeconds: state?.cooldownSeconds ?? null,
            ...(runtime.lastAttempt || runtime.lastSkip ? { lastGate: ctx.pick(runtime.lastAttempt || runtime.lastSkip,
              ["at", "reason", "field", "actual", "limit"]) } : {}),
            cooldownUntil: clock?.cooldownEndsAt ?? null };
        }), 650),
        { active: bounded(clocks.responses.filter(c => c.forceReturnAt !== undefined || c.restoreNotBefore !== undefined ||
          c.cueEndsAt !== undefined).map(c => ctx.pick(c, ["responseId", "forceReturnAt", "nextReturnCheckAt",
          "forecastRegainAt", "objectiveReturnBy", "restoreNotBefore", "cueEndsAt"])), 200),
          preview: bounded((forecast?.reflexes || []).filter(r => r.departurePreview).map(r => ({
            id: r.id, status: r.departurePreview.status || r.departurePreview.return?.status,
            reason: r.departurePreview.reason || r.departurePreview.return?.reason, regainAt: r.departurePreview.return?.regainedAt,
          })), 160),
          conditions: bounded((nextProgram?.responses || []).flatMap(r => {
            const spec = deps.CaptainOrders.returnSpec(r.payloadDefense?.return || r.escape?.return || r.cover?.return);
            return spec ? [{ id: r.id, quiet: spec.quietSeconds, maxAway: spec.maxAwaySeconds, deadline: spec.returnBy ?? null }] :
              r.ranging ? [{ id: r.id, duration: r.ranging.duration, onlyIfStillOwned: true }] :
                r.revert ? [{ id: r.id, quiet: r.revert.afterSeconds, onlyIfStillOwned: true }] : [];
          }), 160), basis: "Conditional own/public forecast, not survival or site qualification." },
        bounded(fire.map(r => ctx.pick(r, ["contactId", "moduleId", "eligible", "reason", "bindingReason"])), 130),
        bounded([...fieldRows.values()].map(({ row }) => row[6]).filter(Boolean).slice(-2), 140),
        { source: program?.authoritySource || "unspecified", nextSource: nextProgram?.authoritySource || null,
          systems: nextProgram?.authority?.systems || [], flight: nextProgram?.authority?.flightModes || [],
          moduleFields: nextProgram?.authority?.moduleMissions === true,
          ...(!ctx.operational(ship, "drive") ? { movement: "no-live-drive: neither delegation nor mandatory safety can create thrust" } : {}),
          gates: "Authority, terrain, threat benefit and objective/return limits rechecked at trigger; omitted field detail follows." }];
      for (const list of [overviewRow[6], overviewRow[5], overviewRow[2].diff, overviewRow[1].physical,
        overviewRow[3], overviewRow[4].conditions, overviewRow[4].active, overviewRow[4].preview])
        while (ctx.bytes(overviewRow) > 2800 && list.rows.length) { list.rows.pop(); list.omitted++; }
      selected.unshift(overviewRow);
    }
    return selected;
  }
function captainOrderTimeline(view, ship, command = {}) {
    const installed = ship.captain?.program || view.source.standingOrders;
    const { own: boundaryOwn, unavailable } = ctx.officerBoundary(view, command);
    const boundary = boundaryOwn.find(s => s.id === ship.id);
    const authored = command.groups?.some(group => group.shipIds?.includes(ship.id)) ? defencePatch(boundary || ship, command) : undefined;
    const program = authored?.captain || boundary?.captain?.program || installed;
    const probe = boundary || ship, policy = ctx.captainPolicyProbe(view, probe, program, authored, command, boundaryOwn, unavailable);
    const { packet, review, patch } = policy;
    const clocks = captainClocks(view, ship), entries = ((ship.captain?.trace || ship.captainTrace)?.entries || [])
      .slice().sort((a, b) => (b.lastAt ?? b.at) - (a.lastAt ?? a.at));
    const applied = entries.find(e => ["applied", "partial", "restored", "resumed"].includes(e.status));
    const acceptedChanges = entry => (entry?.changes || []).filter(c =>
      !(entry.latestReceipt || entry.receipt)?.appliedFields ||
      (entry.latestReceipt || entry.receipt).appliedFields.includes(c.field));
    const rejected = entries.find(e => e.rejectedWrites?.length);
    const latest = Math.max(applied?.at ?? -Infinity, rejected?.at ?? -Infinity);
    const owner = value => value ? `${value.kind}${value.id ? ":" + value.id : ""}${ctx.finite(value.at) ? `@${value.at}` : ""}` : "commander";
    const forecast = program && probe.alive !== false ? ctx.officerFlightForecast(probe, program, policy) : null;
    const coverage = deps.CaptainOrders.liveCoverage(program, probe);
    const predicates = program ? deps.CaptainOrders.rehearse(program, packet, review).map(r => {
      const missing = coverage.unavailable.find(row => row.id === r.id);
      return missing ? { ...r, wouldFire: false, reason: missing.reason || "hardware-ineligible" } : r;
    }) : [];
    const receipts = [...new Map(entries.map(e => [e.id, e])).keys()].map(id => {
      const entry = entries.find(e => e.id === id);
      return entry.latestReceipt || entry.receipt;
    }).filter(Boolean);
    const effectiveOrders = deps.Commands.effectiveOrderTable(probe, { patch, program, time: view.time,
      staged: !!command.reconfigure?.length, predicates, receipts });
    const cues = ctx.sensorCueDiagnostics(view, probe, command);
    for (const row of effectiveOrders.rows) {
      const cue = cues.find(c => c.moduleId === row.moduleId);
      const ids = row.type === "sensor" ? [row.effective.targetId] :
        row.type === "laser" ? row.effective.targetIds || [] : [];
      row.aliases = ids.filter(Boolean).map(id => {
        const c = ctx.canonicalContact(view, id, ship.id), resolvedAt = c?.measurementEpoch ?? c?.epoch;
        const epoch = row.type === "sensor" && ctx.finite(cue?.cueMeasurementAt) ? cue.cueMeasurementAt : resolvedAt;
        return { authored: id, resolved: c?.id ?? null,
          measurementAt: ctx.finite(epoch) ? epoch : null, ageSeconds: ctx.finite(epoch) ? Math.round((view.time - epoch) * 1000) / 1000 : null,
          ...(ctx.finite(resolvedAt) && resolvedAt !== epoch ? { resolvedMeasurementAt: resolvedAt } : {}),
          ...(!c ? { reason: view.bodies.some(b => b.id === id) ? "public-body" : "not-on-this-receiver" } : {}) };
      });
      if (cue) row.cue = ctx.pick(cue, ["cue", "localId", "cueMeasurementAt", "cueOriginalAgeSeconds",
        "independentMeasurementAt", "independentAgeSeconds", "staleIndependentAcquisition", "status"]);
    }
    const ownerLines = deps.Commands.ownerView(ship, patch, program).lines;
    const writeRoutes = [...new Map((program?.responses || []).flatMap(response =>
      deps.Commands.responseWriteRoutes(probe, response, patch).map(row => [JSON.stringify([row.responseId, row.owner.scope, row.field, row.status, row.gate]),
        { id: row.responseId, field: row.field, owner: `${row.owner.scope}/${row.owner.kind}`, status: row.status,
          proposed: row.proposed !== undefined && ctx.bytes(row.proposed) <= 200 ? row.proposed :
            { detail: "effective-order rows", ...(Array.isArray(row.proposed) ? { elements: row.proposed.length } : {}) },
          ...(row.gate ? { gate: row.gate, recovery: row.recovery } : {}) }]))).values()];
    const summary = { record: "captain-timeline", purpose: "effective-control-receipt", shipId: ship.id, at: view.time,
      autonomy: deps.CaptainOrders.autonomySummary(packet.own, program).line,
      ...deps.CaptainOrders.effectivePreview(program, probe, patch),
      installedRevision: ship.captain?.revision ?? null, staged: !!patch?.captain,
      hardware: command.reconfigure?.length ? "post-reconfiguration for staged predicates/branches" : "current",
      ...(patch?.captain || command.reconfigure?.length ? { boundary: {
        status: "not-installed", liveModules: (probe.inventory || []).filter(m => m.hp > 0).length,
        ...(policy.unavailable ? { forecastUnavailable: policy.unavailable } : {}),
        flightModes: program?.authority?.flightModes || [], systems: program?.authority?.systems || [],
        moduleWrites: program?.authority?.moduleMissions === true,
      } } : {}),
      flight: { mode: ship.flight?.mode, owner: owner(ship.flightOwner) },
      control: { modules: effectiveOrders.rows.length, shadowed: effectiveOrders.rows.filter(r => r.shadows).length,
        blocked: effectiveOrders.rows.filter(r => r.blocked?.length).length,
        coverage: { prepared: coverage.prepared, eligible: coverage.eligible },
        staleCues: cues.filter(c => c.staleIndependentAcquisition).map(c => [c.moduleId, c.cueOriginalAgeSeconds]),
        override: "Edit winning group/module or resolveShadows:true; hull defaults can remain shadowed. Restoration preserves newer commander edits; replacing flight/program cancels saved returns." },
      ...(writeRoutes.length ? { routing: writeRoutes.slice(0, 2), omittedRoutes: Math.max(0, writeRoutes.length - 2) } : {}),
      mustSee: effectiveOrders.notices.slice(0, 3).map(n => ctx.pick(n, ["code", "moduleIds", "responseId", "reason", "message", "recovery"])),
      omittedNotices: Math.max(0, effectiveOrders.notices.length - 3),
      last: ctx.finite(latest) ? { at: latest,
        ...(applied ? { applied: { id: applied.id, at: applied.at, status: applied.status,
          fields: acceptedChanges(applied).slice(0, 6).map(c => c.field),
          omittedFields: Math.max(0, acceptedChanges(applied).length - 6) + (applied.omittedChanges || 0),
          writes: acceptedChanges(applied).filter(c => !c.field.endsWith(".groups")).slice(0, 2)
            .map(c => ({ field: c.field, value: c.after?.value, owner: c.after?.owner })),
          ...(applied.retarget ? { retarget: { groups: applied.retarget.groups.slice(0, 2).map(g => ({
            mode: g.mode, targets: g.targets.slice(0, 2),
            omittedTargets: (g.omittedTargets || 0) + Math.max(0, g.targets.length - 2) })),
            omittedGroups: (applied.retarget.omittedGroups || 0) + Math.max(0, applied.retarget.groups.length - 2) } } : {}),
          omittedWrites: Math.max(0, acceptedChanges(applied).length - 2) + (applied.omittedChanges || 0) } } : {}),
        ...(rejected ? { rejected: { id: rejected.id, at: rejected.lastAt ?? rejected.at,
          writes: rejected.rejectedWrites.slice(0, 2).map(w => ctx.pick(w,
            ["moduleId", "field", "code", "reason", "actual", "limit", "owner", "recovery"])),
          omittedWrites: Math.max(0, rejected.rejectedWrites.length - 2) } } : {}) } : null,
      owners: ownerLines.slice(0, 4), omittedOwners: Math.max(0, ownerLines.length - 4),
      predicates: predicates.slice(0, 2).map(r => ({
        ...ctx.pick(r, ["id", "trigger", "wouldFire", "threshold", "reason", "remaining", "cooldown", "cooldownSeconds"]),
        value: r.value && typeof r.value === "object" && ctx.bytes(r.value) > 320 ? {
          ...ctx.pick(r.value, ["contact", "bearing", "ranged", "reason", "tcaSeconds", "missKm", "closingKmS", "positionSigmaAtCPAKm", "envelopeKm"]),
          detail: "predicate rows below" } : r.value,
        maxCount: (() => { const response = program.responses.find(p => p.id === r.id);
          return response?.[deps.Reflexes.kind(response)]?.maxCount ?? response?.evasion?.maxCount ?? response?.rearm?.maxCount ?? null; })(),
      })),
      omittedPredicates: Math.max(0, predicates.length - 2),
      returns: forecast?.card?.returnPreviews?.slice(0, 2).map(r => ({
        ...ctx.pick(r, ["responseId", "status", "reason", "regainedAt", "admission", "resumes"]),
        objectiveCost: r.objectiveCost ? { ...ctx.pick(r.objectiveCost, ["awaySeconds", "couplingLost", "siteWorkContinues"]),
          objectives: r.objectiveCost.objectives?.map(x => ctx.pick(x, ["bodyId", "couplingLostSeconds", "objectiveDelaySecondsUpperBound"])) } : null,
      })) || [],
      omittedReturns: Math.max(0, (forecast?.card?.returnPreviews?.length || 0) - 2) + (forecast?.card?.omittedReturnPreviews || 0),
      activeReturn: clocks.responses.filter(r => r.forceReturnAt !== undefined || r.restoreNotBefore !== undefined ||
        r.cueEndsAt !== undefined).slice(0, 2).map(r => ctx.pick(r,
          ["responseId", "forceReturnAt", "nextReturnCheckAt", "forecastRegainAt", "restoreNotBefore", "cueEndsAt"])),
      meaning: "Historical receipts; staged programs are not installed. Rejected flight can retain system writes; null return=unknown.",
      detail: { kind: "officers", id: ship.id, facet: "history" } };
    // Keep the actionable verdict in the first bounded page; full branches/predicates follow.
    while (ctx.bytes(summary) > 2500 && summary.owners.length) { summary.owners.pop(); summary.omittedOwners++; }
    while (ctx.bytes(summary) > 2500 && summary.returns.length > 1) { summary.returns.pop(); summary.omittedReturns++; }
    if (ctx.bytes(summary) > 2500 && summary.returns.length)
      summary.returns[0] = ctx.pick(summary.returns[0], ["responseId", "status", "reason", "resumes"]);
    while (ctx.bytes(summary) > 2500 && summary.predicates.length) { summary.predicates.pop(); summary.omittedPredicates++; }
    while (ctx.bytes(summary) > 2500 && summary.last?.applied?.writes.length > 1) {
      summary.last.applied.writes.pop(); summary.last.applied.omittedWrites++;
    }
    const transitions = entries.map(e => e.source === "doctrine:log" ? doctrineLogRow(e) : ({
      record: "transition", at: e.lastAt ?? e.at, ...(e.lastAt !== undefined ? { firstAt: e.at, reviews: e.reviews } : {}),
      id: e.id, programRevision: e.programRevision, trigger: e.trigger, status: e.status, reason: e.reason,
      evidence: e.latestInputs || e.inputs || null,
      ...((e.latestReceipt || e.receipt) ? { receipt: e.latestReceipt || e.receipt } : {}),
      writes: acceptedChanges(e).map(c => ({ field: c.field, value: c.after?.value, owner: c.after?.owner })),
      ...(e.omittedChanges ? { omittedWrites: e.omittedChanges } : {}),
      ...(e.rejectedWrites ? { rejectedWrites: e.rejectedWrites } : {}),
      ...(e.retarget ? { retarget: e.retarget } : {}),
      ...(e.stage ? { acceptance: e.stage } : {}),
      ...(e.restoration ? { restoration: e.restoration } : {}),
    }));
    const moduleRows = effectiveOrders.rows.flatMap(row => ctx.boundedInspectionRows({ record: "module-table", ...row }, 2400));
    return [summary, ...moduleRows, ...transitions,
      ...predicates.map(r => ({ record: "predicate", ...r })),
      ...(forecast?.reflexes || []).filter(r => r.departurePreview).map(r =>
        ({ record: "return-branch", id: r.id, ...r.departurePreview })),
      { record: "return-clocks", responses: clocks.responses },
      { record: "trace-coverage", retained: entries.length, omitted: (ship.captain?.trace || ship.captainTrace)?.omitted || 0 }]
      .flatMap(row => ctx.boundedInspectionRows(row));
  }
function doctrineLogRow(entry) {
    return { record: "doctrine-log", at: entry.at, doctrineId: entry.doctrineId, key: entry.key, message: entry.reason,
      changedOrders: entry.changedOrders, ...(entry.applied ? { applied: entry.applied } : {}) };
  }
function effectiveMd1Policy(program, limit) {
    const { limit: cap, reserve, reserveSignals } = CaptainSchema.md1Policy(program, limit);
    return { limit: cap, reserveDecisions: reserve, reserveSignals: reserveSignals.slice(),
      decisionSeconds: program ? CaptainSchema.watchDecisionSeconds(program) : null };
  }
function captainTimeline(view, ship, includeCurrent = true) {
    const clocks = captainClocks(view, ship), program = ship.captain?.program || view.source.standingOrders;
    const md1 = ship.captain?.md1Budget ?? view.source.captainTask?.md1Budget ?? ship.captainMd1Budget;
    const transitions = ((ship.captain?.trace || ship.captainTrace)?.entries || []).map(e => e.source === "doctrine:log" ? doctrineLogRow(e) : ({
      record: "transition", ...e, ...(ctx.finite(e.lastAt) ? { firstAt: e.at, at: e.lastAt,
        inputs: e.latestInputs || e.inputs, clocks: e.latestClocks || e.clocks,
        ...(e.latestWakeBudget ? { wakeBudget: e.latestWakeBudget } : {}),
        ...(e.latestMd1Budget ? { md1Budget: e.latestMd1Budget } : {}) } : {})
    })).sort((a, b) => b.at - a.at);
    if (ship.alive === false || ship.inventory && !ship.inventory.some(m => m.hp > 0)) return transitions;
    const setting = (scope, fields, owner) => Object.entries(fields || {}).map(([field, value]) =>
      ({ record: "current-setting", at: view.time, scope, field, value, owner: owner(field) }));
    const current = includeCurrent ? officerCurrentRows(view, ship) : [], shown = [];
    const card = { record: "CURRENT", at: view.time, columns: officerCurrentColumns, rows: shown,
      omittedRows: current.length, inspect: { kind: "officers", id: ship.id, facet: "current" },
      meaning: "Installed own state; event gates are not guaranteed actuation. Latest historical transitions follow; no survival benefit inferred." };
    for (const row of current) {
      if (ctx.bytes({ ...card, rows: shown.concat([row]), omittedRows: card.omittedRows - 1 }) > 3200) break;
      shown.push(row);
      card.omittedRows--;
    }
    return [card, ...(md1 ? [{ record: "md1-budget", at: view.time, ...md1,
      reserveDecisions: md1.reserve, decisionSeconds: program ? CaptainSchema.watchDecisionSeconds(program) : null }] : []),
      ...transitions,
      ...(ship.captain?.wakeBudget || ship.captainWakeBudget ?
        [{ record: "wake-budget", at: view.time, ...(ship.captain?.wakeBudget || ship.captainWakeBudget) }] : []),
      { record: "current-flight", at: view.time, owner: ship.flightOwner || { kind: "commander" },
        flight: ship.flight, progress: ship.flightProgress || null, clock: clocks.flight,
        recovery: ship.flightRecovery || ship.captain?.flightRecovery || null },
      ...Object.entries(ship.systems || {}).flatMap(([type, fields]) => setting(`systems.${type}`, fields,
        field => ship.systemOwners?.[type]?.[field] || { kind: "commander" })),
      ...(ship.inventory || []).flatMap(m => setting(`modules.${m.id}`, deps.Commands.moduleSettings(ship, m),
        field => deps.Commands.moduleOwner(ship, m, field, null, view.time))),
      ...(ship.inventory || []).filter(m => m.captureState?.flight).map(m =>
        ({ record: "current-capture-task", at: view.time, moduleId: m.id,
          flight: m.captureState.flight, originId: m.captureState.originId ?? null,
          captureTarget: m.captureState.captureTarget ?? null })),
      ...clocks.capture.map(c => ({ record: "capture-clock", at: clocks.at, ...c })),
      ...(clocks.looseCapture || []).map(c => ({ record: "loose-capture-clock", at: clocks.at, ...c })),
      ...(clocks.docking ? [{ record: "docking-clock", at: clocks.at, ...clocks.docking }] : []),
      { record: "officer-clock", at: clocks.at, ...clocks.officer },
      ...clocks.responses.map(c => ({ record: "response-clock", at: clocks.at, ...c })),
      { record: "clock-basis", meaning: clocks.meaning, program: program?.preset || null }];
  }
function parseInspectRequest(view, args, context) {
    if (!args || typeof args !== "object" || Array.isArray(args)) throw ctx.error("inspect", "Supply named inspection fields.");
    for (const k of Object.keys(args)) if (!["kind", "id", "facet", "cursor", "snapshotId", "baselineId", "bodyId", "referenceId", "draftHash", ...Object.keys(ctx.eventFilterFields)].includes(k)) throw ctx.error(k, "Unknown inspection field.", ["kind", "id", "facet", "cursor", "snapshotId", "baselineId", "bodyId", "referenceId", "draftHash", ...Object.keys(ctx.eventFilterFields)]);
    const { kind, cursor = 0 } = args, requestedFacet = args.facet ?? "summary";
    let { id } = args, addressedReceiver = null;
    if (id === undefined && view.own.length === 1 &&
        (kind === "ship" && requestedFacet === "doctrine" || kind === "officers" && requestedFacet === "trace"))
      id = view.own[0].id;
    if (kind === "contact" && typeof id === "string") {
      const ref = ctx.parseReference(id);
      if (!ref) throw ctx.error("id", "Use a delivered address from contact facet:addresses or lookup.");
      if (ref.scope === "receiver") addressedReceiver = ref.memberId;
    }
    const kinds = view.scope === "receiver" ? ctx.receiverKinds : ctx.kinds;
    if (!kinds.includes(kind)) throw ctx.error("kind", "Unknown inspection kind in this scope.", kinds);
    if (kind === "squadron" && (view.scope !== "commander" || view.source.phase === "deployment"))
      throw ctx.error("kind", "Squadron inspection is available to the owning commander after deployment.");
    const allowedFacets = ctx.kindFacets[kind].filter(f => view.scope !== "receiver" || ctx.receiverFacets.includes(f));
    const facet = !allowedFacets.includes(requestedFacet) && ctx.facetAliases[kind]?.[requestedFacet] || requestedFacet;
    const retry = { kind: requestedFacet === "escape" && ["ship", "flight"].includes(kind) ? "officers" : kind,
      ...(typeof id === "string" ? { id } : {}), facet: requestedFacet === "escape" &&
        ["ship", "flight"].includes(kind) ? "escape" : allowedFacets[0] };
    if (!ctx.facets.includes(facet)) throw ctx.facetError("Unknown inspection facet.", allowedFacets, retry);
    if (!allowedFacets.includes(facet)) throw ctx.facetError(`Facet is unavailable for ${kind} in this scope.`, allowedFacets, retry);
    if (args.bodyId !== undefined && (kind !== "flight" || facet !== "routes")) throw ctx.error("bodyId", "bodyId applies only to flight facet routes.");
    if (args.referenceId !== undefined && (kind !== "ship" || !["experiments", "experiment-detail", "crisis"].includes(facet)))
      throw ctx.error("referenceId", "referenceId applies to ship experiments, experiment-detail or crisis.");
    if (id !== undefined && typeof id !== "string") throw ctx.error("id", "IDs must be strings.");
    if (!Number.isInteger(cursor) || cursor < 0) throw ctx.error("cursor", "Cursor must be a nonnegative integer.");
    if (args.snapshotId !== undefined && args.snapshotId !== ctx.snapshot(view)) throw ctx.error("snapshotId", "This inspection belongs to a different snapshot; reopen the current index.");
    const currentDraft = context.draft?.snapshotId === ctx.snapshot(view) ? context.draft : null;
    const draftFacet = kind === "officers" && facet === "current" || kind === "ship" && ["captain-timeline", "effective-captain", "departure", "defense"].includes(facet) ||
      ["ship", "orders", "officers"].includes(kind) && facet === "effective-orders";
    if (args.draftHash !== undefined && (!draftFacet || args.draftHash !== currentDraft?.hash))
      throw ctx.error("draftHash", kind === "ship" && facet === "captain-timeline" ?
        "The staged captain timeline changed; reopen ship facet:captain-timeline without its old cursor/draftHash." :
        "The CURRENT boundary diff changed; reopen officers facet:current without its old cursor/draftHash.");
    if (args.baselineId !== undefined && kind !== "changes") throw ctx.error("baselineId", "A baseline applies only to changes.");
    if (kind === "events" && id && facet === "history" && args.snapshotId === undefined) throw ctx.error("snapshotId", "Exact event-group members require the addressed snapshotId.");
    const filter = ctx.pick(args, Object.keys(ctx.eventFilterFields));
    // For contacts, shipId names the receiving hull whose delivered address should be shown.
    let contactReceiver =
      (kind === "contact" && Object.keys(filter).length === 1 && typeof filter.shipId === "string" ? filter.shipId : addressedReceiver);
    if (kind === "contact" && facet === "summary" && contactReceiver === null && id &&
        view.own.some(s => s.id === id) && !view.contacts.some(c => ctx.matchesContact(c, id))) {
      contactReceiver = id; id = undefined;
    }
    if (typeof filter.shipId === "string" && contactReceiver !== null) delete filter.shipId;
    const operationWindow = kind === "evidence" && facet === "operations" &&
      Object.keys(filter).every(key => key === "since" || key === "until");
    if (view.scope === "commander" && requestedFacet === "full" && ["modules", "orders"].includes(kind) &&
        typeof filter.shipId === "string" && Object.keys(filter).length === 1) {
      const failure = ctx.error("shipId", `Use id for the ${kind} subject; shipId selects a contact receiver or filters events.`);
      failure.issues[0].recovery = "Remove shipId and use id with a visible own hull ID, or omit both for the index.";
      throw failure;
    }
    if (Object.keys(filter).length) {
      if (kind !== "events" && !operationWindow)
        throw ctx.error("kind", "Event filters apply only to events; evidence operations also accepts since/until.");
      deps.Commands.validate(filter, { type: "object", properties: ctx.eventFilterFields, additionalProperties: false });
      if (args.since > args.until) throw ctx.error("since", "since must not exceed until.");
    }
    let data, comparison, grouped, payloadAssessment;
    return { args, kind, cursor, requestedFacet, facet, id, addressedReceiver, currentDraft, draftFacet, filter, contactReceiver, operationWindow };
  }
  function strikeTimeline(view, req, ship) {
    const now = view.time, finite = ctx.finite, round = value => finite(value) ? Math.round(value * 100) / 100 : null;
    const bodies = view.bodies, selected = req.id ? [ship()] : view.own, rows = [];
    let apertures;
    const duty = s => {
      if (!s || s.duty >= 1) return true;
      const phase = ((now - s.phase) % s.period + s.period) % s.period;
      return s.duty > 0 && (phase < s.period * s.duty - 1e-9 || s.period - phase < 1e-9);
    };
    const covered = (x, y, layer) => {
      apertures ??= view.own.filter(s => s.alive !== false && [s.x, s.y].every(finite)).flatMap(s =>
        ctx.sensorApertures(view, s).flatMap(a => {
          if (!["active", "passive-only"].includes(a.status)) return [];
          const settings = s.effectiveSensors?.find(g => g.moduleIds?.includes(a.moduleId)) ??
            deps.Commands.moduleSettings(s, s.inventory.find(m => m.id === a.moduleId));
          return settings.enabled !== false && duty(settings.schedule) ? [{ ...a, ship: s }] : [];
        }));
      return apertures.some(a => {
        const s = a.ship;
        if ((s.layer ?? 0) !== layer) return false;
        const dx = x - s.x, dy = y - s.y, span = dx * dx + dy * dy, angle = Math.atan2(dy, dx) - a.heading;
        if (a.width < 2 * Math.PI - 1e-9 &&
            !(Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) <= a.width / 2)) return false;
        return layer !== 0 || !bodies.some(b => {
          const rx = b.x - s.x, ry = b.y - s.y;
          const f = span > 0 ? Math.max(0, Math.min(1, (rx * dx + ry * dy) / span)) : 0;
          return Math.hypot(rx - f * dx, ry - f * dy) <= b.radius;
        });
      });
    };
    for (const hull of selected) {
      const progress = hull.flightProgress, flight = ctx.active(hull), mode = flight.mode;
      if (hull.alive === false || ["complete", "completed", "failed"].includes(progress?.status) ||
          !["strike", "breach-intercept"].includes(mode)) continue;
      const terminal = progress?.breachTerminal ?? flight, plan = hull.interceptPlan, execution = plan?.execution;
      const requested = progress?.targetBinding?.contactId ?? execution?.arming?.contactId ??
        terminal.contactId ?? flight.contactId;
      const targetLayer = mode === "breach-intercept" ? flight.toLayer ?? 0 : hull.layer ?? 0;
      const track = requested && ctx.resolveReceiverContact(view, requested, hull.id, { localOnly: true, layer: targetLayer }).contact;
      const stateEpoch = track?.stateEpoch ?? track?.epoch;
      const ranged = track && ["track", "cargo"].includes(track.kind) && [track.x, track.y, track.vx, track.vy, stateEpoch].every(finite);
      const body = bodies.find(b => b.id === flight.bodyId);
      const target = ranged ? track : body ?? flight.point;
      const age = track ? ctx.contactAge(view, track) : null, localLayer = hull.layer ?? 0;
      const spoolAt = progress?.breachSpool?.startedAt;
      const spoolLeft = localLayer === targetLayer ? 0 : finite(spoolAt) ?
        Math.max(0, spoolAt + deps.Physical.BREACH_SPOOL_SECONDS - now) : null;
      const vx = target?.vx ?? 0, vy = target?.vy ?? 0;
      const since = ranged ? now - stateEpoch : flight.point ? now - (flight.startedAt ?? now) : 0;
      let x = target?.x + vx * since, y = target?.y + vy * since;
      if (body && target === body && mode === "breach-intercept") {
        const scales = view.rules.layerScales ?? [1, .25, .0625], ratio = scales[targetLayer] / scales[localLayer];
        const angle = Math.atan2(hull.y * ratio - y, hull.x * ratio - x), r = body.radius + (hull.radius ?? 0) + 100;
        x += r * Math.cos(angle); y += r * Math.sin(angle);
      }
      let passAt = null, miss = null;
      const currentPass = ranged && finite(age) && age <= 180 && ctx.passOf(execution, view.rules.blastRadius);
      if (finite(currentPass?.estimatedClosestApproachAt) && currentPass.estimatedClosestApproachAt >= now) {
        passAt = currentPass.estimatedClosestApproachAt; miss = currentPass.estimatedMissKm;
      } else if (spoolLeft !== null && (!ranged || finite(age) && age <= 180) &&
          [x, y, hull.x, hull.y, hull.vx, hull.vy].every(finite)) {
        const scales = view.rules.layerScales ?? [1, .25, .0625], ratio = scales[targetLayer] / scales[localLayer];
        const dx = x + vx * spoolLeft - (hull.x + hull.vx * spoolLeft) * ratio;
        const dy = y + vy * spoolLeft - (hull.y + hull.vy * spoolLeft) * ratio;
        const dvx = vx - hull.vx, dvy = vy - hull.vy, v2 = dvx * dvx + dvy * dvy;
        const lead = v2 > 1e-12 ? Math.max(0, -(dx * dvx + dy * dvy) / v2) : 0;
        passAt = now + spoolLeft + lead;
        miss = Math.hypot(dx + dvx * lead, dy + dvy * lead);
      }
      const inventory = hull.inventory ?? [], warhead = inventory.some(m => m.type === "warhead" && m.hp > 0);
      const arming = execution?.arming;
      rows.push({ shipId: hull.id, mode, targetId: track?.id ?? flight.bodyId ?? (flight.point ? "point" : requested ?? null),
        shielded: inventory.some(m => m.type === "shield" && m.hp > 0 && !m.payloadId &&
          deps.Commands.moduleSettings(hull, m).enabled !== false),
        armed: warhead && terminal.mode === "strike" && arming?.shipId === hull.id && finite(arming.armedAt) && arming.armedAt <= now,
        armMode: warhead ? terminal.arm ?? "terminal" : null,
        etaSeconds: passAt === null ? null : round(passAt - now), estimatedPassAt: round(passAt), estimatedMissKm: round(miss),
        positionSigmaKm: ranged ? round(deps.Commands.strikePositionSigma(track, now, view.rules.sensing?.assumedAcceleration)) : null,
        trackAgeSeconds: round(age), sensorCoverage: [x, y].every(finite) ? covered(x, y, targetLayer) : null });
    }
    rows.sort((a, b) => (a.etaSeconds ?? Infinity) - (b.etaSeconds ?? Infinity) || a.shipId.localeCompare(b.shipId));
    const strikeTimeline = [];
    let end = req.cursor;
    while (end < rows.length && strikeTimeline.length < 8) {
      strikeTimeline.push(rows[end]);
      if (strikeTimeline.length > 1 && ctx.bytes(strikeTimeline) > 2800) { strikeTimeline.pop(); break; }
      end++;
    }
    return { strikeTimeline, total: rows.length, omitted: Math.max(0, rows.length - end),
      meaning: "Installed own flight only. ETA is a delivered-estimate or coast closest approach, not a detonation time. An unscheduled spool or missing/stale track can leave ETA unknown. Coverage is current same-layer sensor aperture and public line of sight, not guaranteed detection, future duty or relay.",
      next: end < rows.length ? { kind: "flight", facet: "strikes", ...(req.id && { id: req.id }), cursor: end,
        snapshotId: ctx.snapshot(view) } : null };
  }
  function inspectTacticalFacet(view, req, ship, context) {
    const { args, kind, cursor, requestedFacet, facet, id, addressedReceiver, currentDraft, draftFacet, filter, contactReceiver } = req;
    let data, comparison, grouped, payloadAssessment;
    if (kind === "flight" && facet === "strikes") {
      data = strikeTimeline(view, req, ship);
    }
    else if (kind === "contact" && facet === "picture") {
      if (view.scope !== "commander") throw ctx.error("facet", "The display picture requires a commander observation.");
      const receiver = contactReceiver !== null && view.own.find(s => s.id === contactReceiver);
      if (contactReceiver !== null && !receiver) throw ctx.error("shipId", "Choose an own receiving hull.", view.own.map(s => s.id));
      const pictureView = receiver ? { ...view, contacts: view.contacts.filter(c => ctx.receiverHoldsContact(view, receiver, c)) } : view;
      const picture = ctx.trackPictureGroups(pictureView);
      const group = id && picture.groups.find(g => g.reports.some(r => r.id === id || r.members.some(c => c.id === id)));
      if (id && !group) throw ctx.error("id", "Choose a recent picture row ID; stale/unknown hypotheses remain in history/full.");
      data = group ? group.reports.map(r => ({ ...ctx.trackPictureRow(view, { representative: r, reports: [r] }),
        addresses: { kind: "contact", id: r.id, facet: "addresses", snapshotId: ctx.snapshot(view) } })) :
        picture.groups.map(g => ctx.trackPictureRow(view, g));
      if (receiver) for (const row of data) row.members.shipId = receiver.id;
    }
    else if (kind === "contact" && facet === "lookup") {
      if (contactReceiver && !view.own.some(s => s.id === contactReceiver))
        throw ctx.error("shipId", "Choose an own receiving hull.", view.own.map(s => s.id));
      if (id) {
        data = ctx.contactLookup(view, id, contactReceiver);
        let end = cursor;
        const all = data.rows; data.rows = [];
        while (end < all.length && end < cursor + 8) {
          data.rows.push(all[end]);
          if (ctx.bytes(data) > 2800 && data.rows.length > 1) { data.rows.pop(); break; }
          end++;
        }
        data.omitted = Math.max(0, all.length - end);
        data.next = end < all.length ? { kind, id, facet, cursor: end, snapshotId: ctx.snapshot(view),
          ...(contactReceiver ? { shipId: contactReceiver } : {}) } : null;
      } else data = (view.scope === "commander" ? ctx.trackPictureGroups(view).groups : []).map(group => {
        const g = group.representative, compact = ctx.trackPictureRow(view, group);
        return {
        id: g.id, status: g.status, kind: g.representative.kind, ageSeconds: g.evidenceAge,
        receiverHypotheses: compact.likelySameObject.receiverHypotheses,
        likelySameObject: compact.likelySameObject, uncertainty: compact.uncertainty, members: compact.members,
        receivers: g.receivers.slice(0, 3),
        omittedReceivers: Math.max(0, g.receivers.length - 3),
        inspect: { kind, id: g.id, facet } };
      });
    }
    else if (kind === "contact" && facet === "acquisition") {
      data = ctx.contactAcquisition(view, contactReceiver, id);
    }
    else if (kind === "contact" && facet === "apertures") {
      data = ctx.apertureMatrix(view, contactReceiver, id);
    }
    else if (kind === "contact" && facet === "audit") {
      const all = ctx.evidenceFireControl(view, { id, receiverId: contactReceiver }).map(row => {
        const s = view.own.find(s => s.id === row.receiverId);
        const cues = ctx.sensorApertures(view, s).filter(a => ["track", "auto"].includes(a.mode) &&
          a.cue && ctx.canonicalContact(view, a.cue, s.id)?.id === row.localId).map(a => {
          const m = s.inventory.find(m => m.id === a.moduleId);
          return { moduleId: m.id, targetId: a.cue, width: a.width, status: a.status,
            selection: a.authoredCue ? "authored-track" : "automatic-acquisition-projection",
            cueStatus: a.cueStatus, effectiveWriter: a.effectiveWriter, owner: a.cueOwner };
        });
        return { receiverId: row.receiverId, fleetId: row.fleetId, localId: row.localId,
          aliases: row.aliases.slice(0, 2), omittedAliases: row.omittedAliases + Math.max(0, row.aliases.length - 2),
          ...(row.addressResolution ? { resolution: row.addressResolution.status } : {}),
          weapon: row.weapon, moduleIds: row.moduleIds,
          priority: row.designation?.priorityIndex ?? null, listed: row.designation?.listed ?? null,
          priorityIds: row.designation?.priorityIds?.slice(0, 2), omittedPriorities: (row.designation?.omittedPriorities || 0) +
            Math.max(0, (row.designation?.priorityIds?.length || 0) - 2),
          evidence: ctx.pick(row.evidence, ["source", "originId", "observedAt", "stateEpoch", "age", "deliveredAt", "deliveryAgeSeconds", "kind"]),
          current: row.current.status, firstGate: row.current.firstGate ?? row.current.reasons?.[0] ?? null,
          probability: row.current.probability ?? null, lane: row.current.lane ?? null,
          probabilityProvenance: row.current.probability == null ? null : {
            source: "current-standing-battery-gate", evaluatedAt: row.current.probability.evaluatedAt ?? row.current.at,
            observedAt: row.current.probability.evidenceEpoch ?? row.evidence.observedAt, localId: row.localId },
          cues: cues.slice(0, 2), omittedCues: Math.max(0, cues.length - 2),
          detail: { kind: "contact", ...(id || row.localId || row.fleetId ? { id: id || row.localId || row.fleetId } : {}),
            shipId: row.receiverId, facet: "fire-control" } };
      });
      data = { at: view.time, rows: [], total: all.length,
        meaning: "Same receiver-local resolver and current standing gates as fire-control. Probability retains its estimator/evidence epoch; missing gates remain unknown. Ages are original observations, never refreshed by aliases or relays." };
      let end = cursor;
      while (end < all.length && end < cursor + 8) {
        data.rows.push(all[end]);
        if (ctx.bytes(data) > 3200 && data.rows.length > 1) { data.rows.pop(); break; }
        end++;
      }
      data.omitted = Math.max(0, all.length - end);
      data.next = end < all.length ? { kind, ...(id ? { id } : {}), ...(contactReceiver ? { shipId: contactReceiver } : {}),
        facet, cursor: end, snapshotId: ctx.snapshot(view) } : null;
    }
    else if (kind === "ship" && facet === "pattern") {
      const selected = id ? ship() : view.scope === "receiver" ? view.own[0] : null;
      data = selected ? { slot: selected.pattern ?? null,
        ...(view.scope === "receiver" && selected.patternGrants ? { grants: selected.patternGrants } : {}),
        ...(view.scope === "commander" ? { sorties: (view.source.patternInstances || []).filter(row => row.leadId === selected.id),
          strikes: (view.source.strikePlans || []).flatMap(row => row.slots.filter(slot => slot.shipId === selected.id)) } : {}) } :
        { sorties: view.source.patternInstances || [], strikes: view.source.strikePlans || [] };
    }
    else if (kind === "ship" && ["departure", "defense"].includes(facet)) {
      data = id ? ctx.taskInspection(view, ship(), facet, context) :
        view.own.filter(s => s.alive !== false).map(s => ({ shipId: s.id,
          cargo: ctx.captureSlots(view, s).loaded, status: ctx.flightStatus(s, view.time),
          inspect: { kind, id: s.id, facet, snapshotId: ctx.snapshot(view) } }));
    }
    else if (kind === "ship" && facet === "effective-captain") {
      const command = context.command || view.source.ownPending || {}, boundary = ctx.officerBoundary(view, command);
      const scopedContext = { ...context, boundaryUnavailable: boundary.unavailable };
      data = id ? ctx.effectiveCaptain(view, ship(), command, boundary.own, true, scopedContext) :
        view.own.filter(s => s.alive !== false).map(s => ctx.effectiveCaptain(view, s, command, boundary.own, true, scopedContext));
    }
    else if (kind === "ship" && facet === "captain-timeline" && id) {
      data = captainOrderTimeline(view, ship(), context.command || view.source.ownPending || {});
    }
    else if (kind === "ship" && facet === "doctrine") {
      if (!id) data = view.own.map(s => ({ shipId: s.id, inspect: { kind, id: s.id, facet } }));
      else {
        const s = ship(), state = s.doctrineState ?? s.captain?.doctrineState;
        const trace = s.captain?.trace || s.captainTrace;
        data = [...(trace?.entries || []).filter(e => e.source === "doctrine:log").map(doctrineLogRow).reverse(),
          ...deps.CaptainOrders.doctrineSummaries(s.captain?.program || view.source.standingOrders, state)
            .map(doctrine => ({ record: "installed-doctrine", ...doctrine })),
          { record: "trace-coverage", omittedTraceEntries: trace?.omitted || 0 }];
      }
    }
    else if (kind === "ship" && facet === "jamming") {
      data = ctx.jammingSummary(view, ship(), context.command || view.source.ownPending);
    }
    else if (kind === "ship" && facet === "noise") {
      data = id ? ctx.receiverNoiseDiagnostic(view, ship()) :
        view.own.filter(s => s.alive !== false).map(s => ctx.receiverNoiseDiagnostic(view, s)).filter(Boolean);
    }
    else if (kind === "contact" && facet === "fire-control") {
      const all = ctx.evidenceFireControl(view, { id, receiverId: contactReceiver });
      data = { at: view.time, rows: [], total: all.length, omitted: all.length - cursor,
        meaning: "One cell per receiver/contact/weapon group. Aliases share delivered evidence, not confirmed identity. Current gates use standing orders at this boundary; conditionalDesignation tests retargeting only. Aperture overlap uses current 3σ geometry, not detection probability. CV extrapolation does not refresh observation age. Physical proximity and survival unchecked.",
        history: { kind: "ship", ...(contactReceiver ? { id: contactReceiver } : {}), facet: "fire-control-detail" } };
      let end = cursor;
      while (end < all.length && end < cursor + 8) {
        data.rows.push(all[end]);
        if (ctx.bytes(data) > 11000 && data.rows.length > 1) { data.rows.pop(); break; }
        end++;
      }
      data.omitted = Math.max(0, all.length - end);
      data.next = end < all.length ? { kind, ...(id ? { id } : {}), ...(contactReceiver ? { shipId: contactReceiver } : {}),
        facet, cursor: end, snapshotId: ctx.snapshot(view) } : null;
    }
    else if (kind === "ship" && facet === "engagement") {
      const matrices = id ? [ctx.engagementMatrix(view, ship())] : view.own.filter(s => s.inventory?.some(m => m.type === "laser")).map(s => ctx.engagementMatrix(view, s));
      const all = id ? matrices[0].rows : matrices.map(matrix => {
        const states = {};
        for (const row of matrix.rows) states[row.current.status] = (states[row.current.status] || 0) + 1;
        return { shipId: matrix.shipId, status: matrix.status, laserModules: matrix.laserModules, batteryGroups: matrix.batteryGroups,
          candidateCells: states, hullPulses: matrix.hullPulses, window: matrix.window,
          inspect: { kind, id: matrix.shipId, facet, snapshotId: ctx.snapshot(view) } };
      });
      const groups = new Map();
      if (!id) for (const hull of all) {
        const statuses = Object.keys(hull.candidateCells).sort();
        if (!statuses.length) statuses.push(hull.status);
        const key = JSON.stringify([statuses, hull.window]);
        if (!groups.has(key)) groups.set(key, { statuses, window: hull.window,
          shipIds: [], laserModules: 0, hullPulses: 0 });
        const group = groups.get(key);
        group.shipIds.push(hull.shipId); group.laserModules += hull.laserModules;
        group.hullPulses = ctx.finite(group.hullPulses) && ctx.finite(hull.hullPulses) ? group.hullPulses + hull.hullPulses : null;
      }
      data = { ...(id ? { ...matrices[0], rows: [] } : { at: view.time, rows: [],
        groups: [...groups.values()].slice(0, 4).map(g => ({ ...g, hulls: g.shipIds.length,
          shipIds: g.shipIds.slice(0, 8), omittedHulls: Math.max(0, g.shipIds.length - 8) })), omittedGroups: Math.max(0, groups.size - 4),
        meaning: "candidateCells count battery/target evaluations, not targets or hulls. hullPulses are last-window emissions, never hits." }),
        total: all.length, omitted: all.length - cursor };
      let end = cursor;
      while (end < all.length && end < cursor + 8) {
        data.rows.push(all[end]);
        if (ctx.bytes(data) > 11000 && data.rows.length > 1) { data.rows.pop(); break; }
        end++;
      }
      data.omitted = Math.max(0, all.length - end);
      data.next = end < all.length ? { kind, ...(id ? { id } : {}), facet, cursor: end, snapshotId: ctx.snapshot(view) } : null;
    }
    else if (kind === "ship" && facet === "cues") {
      data = (id ? [ship()] : view.own.filter(s => s.alive !== false)).map(s => ctx.cueCard(view, s))
        .filter(row => id || row.sensor.length || row.laser.length);
    }
    else if (kind === "ship" && facet === "sensing") {
      const all = (id ? [ship()] : view.own.filter(s => s.alive !== false)).flatMap(s =>
        ctx.sensingDiagnostics(view, s));
      data = { at: view.time, rows: [], total: all.length, omitted: all.length - cursor,
        explicitCues: all.filter(row => row.authoredCue).length,
        meaning: "Live sensor hardware and own settings, including uncued, automatic, passive and off modes. Explicit track cues add conditional SNR/uncertainty diagnostics; missing measurements are unknown." };
      // Own-group bearing coverage (own settings only); a named hull reports its own group.
      if (!cursor) {
        const receiverHealth = s => s.sensorHealth && { ...s.sensorHealth, anomalies: ctx.sensorTrustAnomalies(s, view) };
        data.sensorHealth = id ? receiverHealth(ship()) : view.own
          .filter(s => s.alive !== false && s.sensorHealth && s.inventory?.some(m => m.type === "sensor" && m.hp > 0))
          .map(s => ({ shipId: s.id, ...receiverHealth(s) }));
        data.coverage = { ...ctx.sensorCoverage(view, { shipId: id ?? undefined }),
          ...(view.scope === "receiver" ? { scope: "own hull only; allied sensor settings are not delivered" } : {}) };
      }
      let end = cursor;
      while (end < all.length && end < cursor + 6) {
        data.rows.push(all[end]);
        if (ctx.bytes(data) > 9500 && data.rows.length > 1) { data.rows.pop(); break; }
        end++;
      }
      data.omitted = Math.max(0, all.length - end);
      data.next = end < all.length ? { kind, ...(id ? { id } : {}), facet, cursor: end, snapshotId: ctx.snapshot(view) } : null;
    }
    else return { handled: false };
    return { handled: true, data, comparison, grouped, payloadAssessment };
  }
  function effectiveWriters(ship, time) {
    const Commands = deps.Commands, writers = { flight: Commands.ownerLabel(ship.flightOwner) };
    for (const type of ["shield", "sensor", "laser"]) {
      const owners = new Set();
      for (const m of ship.inventory || []) if (m.type === type && m.hp > 0) {
        for (const field of Object.keys(Commands.moduleSettings(ship, m)))
          owners.add(Commands.ownerLabel(Commands.moduleOwner(ship, m, field, null, time)));
      }
      writers[type] = owners.size < 2 ? owners.values().next().value ?? null :
        { writers: [...owners].slice(0, 4), omitted: Math.max(0, owners.size - 4) };
    }
    return writers;
  }
  function inspectUnitFacet(view, req, ship, context) {
    const { args, kind, cursor, requestedFacet, facet, id, addressedReceiver, currentDraft, draftFacet, filter, contactReceiver } = req;
    let data, comparison, grouped, payloadAssessment;
    if (["ship", "flight", "modules", "orders", "officers"].includes(kind) && !id &&
      !(kind === "officers" && facet === "current")) data = view.own.map(s => {
        const row = { id: s.id, name: s.name, layer: s.layer, status: ctx.flightStatus(s, view.time),
          ...(s.flightProgress?.failure ? { failure: s.flightProgress.failure } : {}), next: { kind, id: s.id, facet } };
        if (kind === "ship") {
          const own = ctx.captainOwnState({ ...view, own: [s] });
          Object.assign(row, { posKm: own.positionKm, velKmS: own.velocityKmS, hp: [own.hp, own.maxHp],
            cargo: ctx.captureSlots(view, s).loaded, task: deps.Commands.taskSummary(s, view.time, view).task });
        } else if (kind === "flight") {
          const leg = ctx.active(s);
          Object.assign(row, { mode: leg.mode, targetId: leg.bodyId ?? leg.shipId ?? leg.contactId ?? null,
            legIndex: s.flight?.mode === "sequence" ? s.flightProgress?.index ?? 0 : null,
            legCount: s.flight?.mode === "sequence" ? s.flight.legs?.length ?? 0 : 1,
            speedKmS: ctx.finite(s.vx) && ctx.finite(s.vy) ? ctx.r1(Math.hypot(s.vx, s.vy)) : null });
        } else if (kind === "modules") {
          const resource = ctx.resources(view, s);
          Object.assign(row, { inventory: resource.inventory, byType: Object.fromEntries(Object.entries(resource.byType)
            .map(([type, counts]) => [type, ctx.pick(counts, ["count", "operational", "damaged", "destroyed", "burnedOut", "unknown"])])),
          cargo: resource.cargo });
        } else if (kind === "orders") {
          const command = context.command || context.draft?.input?.command || view.source.ownPending;
          Object.assign(row, { flight: s.flight?.mode ?? "coast", hullDefaults: Object.fromEntries(Object.entries(s.systems || {})
            .map(([type, settings]) => [type, ctx.pick(settings, ["mode", "active", "strategy", "targetId"])])),
          moduleOverrides: Object.keys(s.moduleMissions || {}).length,
          drafted: !!command?.groups?.some(g => g.shipIds?.includes(s.id)) });
        } else if (kind === "officers") {
          const program = s.captain?.program;
          Object.assign(row, { program: program ? { mode: program.mode, preset: program.preset ?? null,
            watch: !!program.watch, briefingPresent: !!program.briefing, authority: program.authority ?? null } :
            { mode: "core-only", briefingPresent: false }, compilation: s.captain?.compilation?.status ?? null });
        }
        return row;
      });
    else if (kind === "ship" && facet === "crisis") data = ctx.hullCrisis(view, ship(), context, args.referenceId);
    else if (kind === "ship" && ["experiments", "experiment-detail"].includes(facet)) {
      data = ctx.experimentFacts(view, ship(), args.referenceId);
      if (facet === "experiment-detail") {
        const all = [...Object.entries(data).filter(([key]) => ["firstDetection", "firstRangedFix", "firstOwnShot", "separation"].includes(key))
          .map(([kind, fact]) => ({ kind, fact })), ...ctx.contactMeasurementFacts(view, ship()).map(fact => ({ kind: "contact", fact }))];
        data = { shipId: ship().id, rows: all.slice(cursor, cursor + 1), total: all.length, coverage: data.coverage,
          next: cursor + 1 < all.length ? { kind, id, facet, cursor: cursor + 1, snapshotId: ctx.snapshot(view),
            ...(args.referenceId ? { referenceId: args.referenceId } : {}) } : null };
      }
    }
    else if (kind === "flight" && facet === "feasibility") data = ctx.flightFeasibility(view, ship(), context.command || view.source.ownPending || {}, context.flightRecipe);
    else if (kind === "ship" && facet === "acquisition") data = ctx.acquisitionDiagnostic(view, ship());
    else if (kind === "ship" && facet !== "effective-orders") {
      if (facet === "fire-history") data = ctx.ownFire(view, ship(), 1, cursor);
      else if (facet === "fire-control" || facet === "fire-control-detail") {
        const status = ctx.fireControl(view, ship(), true);
        const count = status.targets.length;
        if (facet === "fire-control-detail") {
          data = { ownFire: status.ownFire, current: status.current, history: status.history,
            ...ctx.pick(status, ["targetEffectMeaning", "shieldCounterNote"]),
            targets: status.targets.slice(cursor, cursor + 1), totalTargets: count,
            omittedTargets: Math.max(0, count - cursor - 1),
            next: cursor + 1 < count ? { kind, id, facet, cursor: cursor + 1, snapshotId: ctx.snapshot(view) } : null };
        } else {
          const rounded = value => ctx.finite(value) ? Math.round(value * 100) / 100 : null;
          const rows = status.targets.map((target, index) => {
            const reasons = Object.entries(target.withheld || {}).sort((a, b) => b[1] - a[1]);
            return [target.contactId, target.currentEvidence.kind, target.currentEvidence.status,
              rounded(target.currentEvidence.age), target.currentEvidence.designationEligible,
              target.eligible ?? 0, target.pulsesEmitted ?? 0, reasons[0]?.[0] ?? null,
              reasons.reduce((sum, [, n]) => sum + n, 0), rounded(target.uncertaintyRadiusKm),
              target.blocker?.id ?? null, target.currentEvidence.source, target.currentEvidence.originId,
              rounded(target.currentEvidence.observedAt), rounded(target.currentEvidence.deliveredAt),
              target.effects?.latestShield ? [target.effects.latestShield.state,
                target.effects.latestShield.ageSeconds, target.effects.latestShield.observedInWindow] : null, index];
          });
          data = { standing: status.standing, current: status.current, history: status.history,
            targetPriorities: status.targetPriorities, omittedTargetPriorities: status.omittedTargetPriorities,
            ...(status.blocker ? { blocker: status.blocker } : {}),
            ...ctx.pick(status, ["ownFire", "aliases", "flightTarget", "spent", "fixedArcs", "fixedArcMeaning", "engagement", "targetEffectMeaning", "shieldCounterNote"]), startTime: status.startTime, endTime: status.endTime,
            columns: ["contactId", "kind", "evidence", "ageSeconds", "designationEligible", "eligibleEvaluations",
              "pulses", "mainRejection", "rejectedEvaluations", "sigmaKm", "blockerId",
              "source", "originId", "observedAt", "deliveredAt", "latestShield", "detailCursor"],
            latestShieldColumns: ["state", "ageSeconds", "observedInWindow"],
            targets: [], totalTargets: count, staleTargets: status.staleTargets,
            omittedTargets: count - cursor, blockers: status.blockers, rejections: ctx.rejectionSummary(status.blockers, 3, status.targets),
            // Bounded summaries keep blockers and fresh unaggregated receiver tracks discoverable from the table.
            ...ctx.pick(status, ["occluders", "omittedOccluders", "freshReceiverTargets", "omittedFreshReceiverTargets"]),
            detail: { kind, id, facet: "fire-control-detail", snapshotId: ctx.snapshot(view) },
            meaning: "Delivered hypotheses, not confirmed enemies. Table evaluations, rejections and blockerId are historical over history.startTime..endTime; current gives boundary eligibility. Evidence ages/provenance are current; evaluations are not shots." };
          let end = cursor;
          while (end < count) {
            data.targets.push(rows[end]);
            // This is the external tool table; leave space for the inspection envelope and cursor.
            if (new TextEncoder().encode(JSON.stringify(data)).length > 12000 && data.targets.length > 1) {
              data.targets.pop(); break;
            }
            end++;
          }
          data.omittedTargets = Math.max(0, count - end);
          data.omittedStaleTargets = status.targets.slice(end).filter(t => t.currentEvidence.status === "stale").length;
          data.next = end < count ? { kind, id, facet, cursor: end, snapshotId: ctx.snapshot(view) } : null;
        }
      } else if (facet === "conditions") {
        data = ctx.conditions(view, ship(), true);
        const combined = ctx.stationCaptureStatus(view, ship());
        if (combined) data.stationCapture = combined;
        data.remaining = data.remaining.slice(cursor, cursor + 8);
        data.omitted = Math.max(0, data.total - cursor - data.remaining.length);
        data.next = cursor + data.remaining.length < data.total ? { kind, id, facet, cursor: cursor + data.remaining.length, snapshotId: ctx.snapshot(view) } : null;
      }
      else if (facet === "resources") {
        const selected = ship();
        data = ctx.resources(view, selected, true);
        if (cursor) delete data.byType;
        else {
          data.byTypeMeaning = "Per-type counts and operational health/charge (min/mean); exact module rows page below.";
          if (view.scope === "commander" && view.source.phase === "planning" && ctx.lostStrikePropulsion(selected))
            data.newPoweredStrikeUnavailable = "all-drives-lost";
        }
        data.modules = data.modules.slice(cursor, cursor + 8);
        data.omitted = Math.max(0, data.total - cursor - data.modules.length);
        data.next = cursor + data.modules.length < data.total ? { kind, id, facet, cursor: cursor + data.modules.length, snapshotId: ctx.snapshot(view) } : null;
      } else data = facet === "full" ? { ...ctx.pick(ship(), ["id", "name", "alive", "layer", "x", "y", "vx", "vy", "mass", "acceleration", "cargoCount", "cargoCapacity", "localFleet", "editable", "incomingBeams"]),
        fireControl: ctx.fireControl(view, ship()) } : ctx.mission(view, ship());
      if (facet === "summary") {
        const own = ctx.captainOwnState({ ...view, own: [ship()] });
        Object.assign(data, { posKm: own.positionKm, velKmS: own.velocityKmS, hp: [own.hp, own.maxHp],
          task: deps.Commands.taskSummary(ship(), view.time, view).task });
      }
      if (["summary", "full"].includes(facet)) {
        const s = ship(), program = view.scope === "receiver" ? view.source.standingOrders : s.captain?.program;
        data.effectiveWriters = effectiveWriters(s, view.time);
        const deceivers = ctx.effectiveDeceivers(view, s);
        if (deceivers.length) data.effectiveDeceivers = deceivers;
        data.captainFlightLocked = deps.Commands.captainFlightLocked(s, view.time);
        const doctrines = deps.CaptainOrders.doctrineSummaries(program, s.doctrineState ?? s.captain?.doctrineState);
        if (doctrines.length) data.doctrines = doctrines;
      }
    }
    else if (kind === "flight" && facet === "routes") {
      const selected = ship(), bodyId = args.bodyId || ctx.active(selected).bodyId;
      if (!view.bodies.some(b => b.id === bodyId)) throw ctx.error("bodyId", "Choose a public target body ID.", view.bodies.map(b => b.id));
      data = ctx.publicRoutes(view, selected, bodyId).routes;
    }
    else if (kind === "flight") {
      const selected = ship(), terminal = facet === "history" ? null : ctx.terminalReadiness(view, selected);
      data = facet === "history" ? selected.trail || [] : { flight: selected.flight, progress: selected.flightProgress ?? null,
        effectiveWriters: effectiveWriters(selected, view.time),
        captainFlightLocked: deps.Commands.captainFlightLocked(selected, view.time),
        recovery: selected.flightRecovery || selected.captain?.flightRecovery || null,
        status: ctx.flightStatus(selected, view.time), geometry: ctx.geometry(view, selected), goal: ctx.mission(view, selected).goal,
        operationReadiness: selected.operationReadiness ?? null,
        ...(facet === "full" && view.scope === "commander" && cursor === 0 ? { strikeExecution: ctx.strikeExecutionReceipts(view, selected) } : {}),
        ...(terminal ? { terminalReadiness: terminal } : {}),
        rescueReadiness: ctx.rescueReadiness(view).filter(r => r.shipId === selected.id) };
      if (terminal) {
        const all = terminal.rangingSupport.rows, offset = args.cursor ?? 0;
        terminal.rangingSupport.rows = all.slice(offset, offset + 4);
        terminal.rangingSupport.omitted = all.length - terminal.rangingSupport.rows.length;
        if (offset + 4 < all.length) data.next = { kind, id, facet, cursor: offset + 4, snapshotId: ctx.snapshot(view) };
      }
    }
    else if (kind === "modules") {
      const owner = view.own.find(s => s.id === id || s.inventory?.some(m => m.id === id));
      if (!owner) throw ctx.error("id", "Choose a visible own ship or physical module ID.",
        view.own.flatMap(s => [s.id, ...(s.inventory || []).map(m => m.id)]));
      const deceivers = ctx.effectiveDeceivers(view, owner);
      const moduleRow = m => {
        const effectiveDeceiver = deceivers.find(row => row.moduleId === m.id);
        return effectiveDeceiver ? { ...m, effectiveDeceiver } : m;
      };
      data = owner.id === id ? (owner.inventory || []).map(moduleRow) :
        { shipId: owner.id, module: moduleRow(owner.inventory.find(m => m.id === id)) };
    }
    else if (["orders", "officers"].includes(kind) && facet === "defence") data = defenceTable(view, ship(), context.command || view.source.ownPending);
    else if (["orders", "officers"].includes(kind) && facet === "schedules") data = effectiveSchedules(view, ship(), context.command || view.source.ownPending);
    else if (["ship", "orders", "officers"].includes(kind) && facet === "effective-orders") {
      const command = context.command || view.source.ownPending || {}, original = ship();
      const boundary = ctx.officerBoundary(view, command);
      const projected = boundary.own.find(s => s.id === original.id) || original;
      const patch = defencePatch(projected, command), program = patch.captain ||
        (view.scope === "receiver" ? view.source.standingOrders : projected.captain?.program);
      const table = deps.Commands.effectiveOrderTable(projected, { patch, program, time: view.time, staged: !!command.reconfigure?.length });
      const overview = ctx.effectiveOrderOverview(view, projected, table.status === "draft-not-installed" ? patch : null, program);
      overview.effectiveOrders = { modules: table.rows.length, ablatedModules: table.ablatedModules,
        columns: ["moduleId", "type", "effective", "writer", "shadows", "conditional", "blocked"] };
      overview.mustSee = table.notices.slice(0, 3).map(n => ctx.pick(n, ["code", "moduleIds", "responseId", "reason", "field", "recovery"]));
      overview.omittedNotices = Math.max(0, table.notices.length - 3);
      data = [overview, ...table.rows.map(row => {
        const { targetId, targetIds } = row.effective;
        const staleCues = [...new Set([targetId, ...(targetIds || [])])].flatMap(id => {
          const c = id && ctx.canonicalContact(view, id, projected.id);
          if (!c || !deps.Targeting.expired(c, view.time)) return [];
          const field = targetIds?.includes(id) ? "targetIds" : "targetId";
          return [{ targetId: id, localId: c.id, cueStatus: "stale-pinned", evidenceAgeSeconds: ctx.contactAge(view, c),
            effectiveWriter: typeof row.writer === "string" ? row.writer : row.writer[field] }];
        });
        return { record: "module-table", ...row, ...(staleCues.length ? { staleCues } : {}) };
      }),
        ...deps.Commands.effectiveOrderDiff(projected, { patch, program, time: view.time }).filter(r => !["module", "hull"].includes(r.record)),
        ...effectiveSchedules(view, ship(), { groups: [{ ...(patch || {}), shipIds: [ship().id] }] }).filter(r => r.record === "restoration")];
    }
    else if (kind === "orders") data = { effectiveOrders: deps.Commands.effectiveOrderTable(ship(), {
      patch: defencePatch(ship(), context.command || view.source.ownPending),
      program: ctx.stagedProgram(ship(), (context.command || view.source.ownPending)?.groups || []), time: view.time }),
      ...ctx.pick(ship(), ["flight", "systems", "docking", "captain"]),
      moduleOrders: (() => { const groups = ((context.command || view.source.ownPending)?.groups || []).filter(g => g.shipIds?.includes(ship().id));
        return deps.Commands.moduleOrderPreview(ship(), groups.at(-1) || null, ctx.stagedProgram(ship(), groups)); })(),
      shieldTimeline: ctx.shieldTimeline({ ...view, own: [ship()] }, context.command || view.source.ownPending || {})[0] ?? null };
    else if (kind === "officers" && facet === "current") {
      const command = context.command || view.source.ownPending || {};
      let boundary = { own: view.own };
      if (command.reconfigure?.length) {
        if (!deps.hooks.system) boundary.error = { status: "server-preview-required",
          recovery: "Use the server CURRENT table for transferred receiver-local cue and authority projections." };
        else try { boundary = ctx.officerBoundary(view, command); }
        catch { boundary.error = { code: "CAPTAIN_BOUNDARY_PROJECTION",
          recovery: "Validate the exact topology draft, then reopen CURRENT. Installed state remains available." }; }
      }
      const moduleHull = id && view.own.find(s => s.inventory?.some(m => m.id === id));
      data = (id ? [moduleHull || ship()] : view.own)
        .filter(s => s.alive !== false && (!s.inventory || s.inventory.some(m => m.hp > 0)))
        .flatMap(s => officerCurrentRows(view, s, command, boundary, moduleHull ? id : null, true, !!id && cursor === 0));
    }
    else if (kind === "officers" && facet === "escape") {
      const s = ship(), program = s.captain?.program || view.source.standingOrders;
      const { packet, review } = ctx.captainPolicyProbe(view, s, program);
      data = ctx.missingStandingGuidance(s) ? { status: "standing-guidance-unavailable", automaticInstallation: false,
        recovery: "Ask the commander to inspect the installed arc; this view does not reassess it." } :
        deps.hooks.captains ? deps.hooks.captains.payloadEscapePreview(packet, review, s) :
        { status: "server-preview-required", automaticInstallation: false,
          recovery: "Use the server captain/flight preview; the local browser projection does not run physics." };
      if (data.install) data.install.arguments.snapshotId = ctx.snapshot(view);
      if (view.scope === "receiver") {
        data.install = null;
        if (data.status === "ready-to-draft") data.status = "commander-review-required";
        data.meaning = "Conditional own-receiver proposal only. The commander must delegate it; this inspection grants no authority or action. Select only an existing authorized action.";
      }
    }
    else if (kind === "officers") {
      const s = ship();
      data = facet === "directive" ? view.scope === "receiver" ? view.source.fleetDirective : s.captain?.fleetDirective :
        facet === "authority" ? (view.scope === "receiver" ? view.source.standingOrders : s.captain?.program)?.authority :
          facet === "standing" ? view.scope === "receiver" ? view.source.standingOrders : s.captain?.program :
            facet === "trace" ? captainTimeline(view, s, cursor === 0) :
            facet === "history" ? { recent: s.captain?.decisions || [], retained: 12,
              trace: s.captain?.trace || s.captainTrace || { entries: [], omitted: 0 },
              thisWindow: view.source.turnReport?.captainActivity?.[s.id] || { entries: [], omitted: 0 },
              ...(s.captain?.responseState ? { responses: s.captain.responseState } : {}),
              lastDecision: s.captain?.lastDecision || null, amendments: s.captain?.amendments || [] } :
              facet === "policy" || facet === "rehearsal" ? (() => {
                const command = context.command || view.source.ownPending;
                const draft = command?.groups?.findLast(g => g.shipIds?.includes(s.id) && (g.captain || g.briefing));
                const { own: fleet, unavailable } = ctx.officerBoundary(view, command);
                const subject = fleet.find(ship => ship.id === s.id) || s;
                const authored = command?.groups?.some(g => g.shipIds?.includes(s.id)) ? defencePatch(subject, command) : undefined;
                const installed = view.scope === "receiver" ? view.source.standingOrders : subject.captain?.program;
                const program = ctx.draftedCaptain(subject, command, view.time)?.program || installed;
                const policy = ctx.captainPolicyProbe(view, subject, program, authored, command, fleet, unavailable);
                const { packet, review, patch } = policy;
                const effectivePreview = deps.CaptainOrders.effectivePreview(program, subject, patch);
                return facet === "rehearsal" ? (() => {
                  const forecast = ctx.officerFlightForecast(subject, program, policy);
                  const apertures = ctx.sensorApertures(view, subject, { groups: patch ? [patch] : [] });
                  return { status: patch ? "draft-not-installed" : "installed", pure: true,
                    ...effectivePreview,
                    effective: deps.Commands.effectivePolicy(subject, { program, patch, time: view.time }),
                    authority: program?.authority,
                    responses: deps.CaptainOrders.rehearse(program, packet, review),
                    nativeAutomation: apertures.map(a => {
                      const m = subject.inventory.find(m => m.id === a.moduleId), settings = deps.Commands.moduleSettings(subject, m, patch);
                      return { moduleId: m.id, modeOwner: deps.Commands.moduleOwner(subject, m, "mode", patch, view.time),
                        configuredMode: settings.mode, configuredWidth: settings.width,
                        activeTransmit: settings.active === true,
                        automatic: settings.mode === "auto", independentOfCaptain: true,
                        predicate: "auto mode plus a native receiver-local cue narrows/retasks the aperture; otherwise configured search",
                        focusWidth: settings.focusWidth ?? view.rules?.sensing?.targeterWidth ?? .7,
                        currentProjection: { ...a, basis: "conditional targeter projection from delivered contacts, not a retained native cue-selection receipt or SYSTEM survey" },
                        nativeRevisitAt: null, revisitBasis: "native cue timers are not published; captain cooldowns do not stop native auto",
                        disableAutomation: { mode: "fixed" },
                        commanderCue: settings.mode === "track" ? settings.targetId ?? null : null };
                    }),
                    ...ctx.officerRollout(view, subject, command, policy.unavailable),
                    returnProofs: forecast ? forecast.reflexes.filter(r => r.departurePreview)
                      .map(r => ({ responseId: r.id, ...r.departurePreview })) :
                      policy.unavailable || ctx.missingStandingGuidance(subject, patch) ?
                        { status: policy.unavailable || "standing-guidance-unavailable",
                          recovery: policy.unavailable === "receiver-peer-state-unavailable" ?
                            "Ask the commander to inspect this boundary with the participating hulls." :
                            "Ask the commander to inspect the installed arc; this view does not reassess it." } :
                        { status: "server-preview-required", recovery: "Use the server rehearsal for receiver-local physical return forecasts." },
                    ...(forecast ? { control: forecast.control, hazards: forecast.hazards, latency: forecast.latency } : {}) };
                })() :
                  { status: draft ? "draft-not-installed" : "installed",
                    ...(effectivePreview.conflicts.length ? effectivePreview : {}),
                    ...ctx.captainPolicyCard(view, subject, program, authored, policy),
                    ...(program?.watch && program.mode !== "hold" ? {
                      md1Budget: effectiveMd1Policy(program, subject.captain?.md1Budget?.limit ??
                        view.source.captainTask?.md1Budget?.limit ?? subject.captainMd1Budget?.limit) } : {}) };
              })() : facet === "policy-detail" ? (() => {
                const installed = view.scope === "receiver" ? view.source.standingOrders : s.captain?.program;
                const authored = view.scope === "receiver" ? view.source.fleetDirective?.program : s.captain?.fleetDirective?.program;
                const command = context.command || view.source.ownPending;
                const next = ctx.draftedCaptain(s, command, view.time);
                const draft = next?.policyChanged || next?.briefingStaged ? next.program : null;
                const patch = command?.groups?.some(g => g.shipIds?.includes(s.id)) ? defencePatch(s, command) : undefined;
                const program = draft || installed, contacts = [...view.contacts.filter(c => view.scope === "receiver" || c.ownerId === s.id),
                  ...Object.values(s.receivedIntel?.contacts || {})];
                const bound = program?.watch && deps.CaptainOrders?.bindActions(program, { time: view.time,
                  own: s, contacts, intelligence: (view.scope === "receiver" ? view.source.intelligence : s.receivedIntel) || {}, bodies: view.bodies,
                  fleetDirective: next?.directive || s.captain?.fleetDirective }, () => {}, null);
                const readiness = bound ? { basis: "receiver-local hooks; physical gates rechecked at execution",
                  boundOptions: bound.actions.length, omitted: bound.omitted,
                  ...(bound.actions.length ? {} : { reason: "No executable watch option until its missing receiver-local hooks or physical gates are available." }) } : null;
                return { ...deps.CaptainOrders.effectivePreview(program, s, patch),
                  effective: { ...deps.Commands.effectivePolicy(s, { program, patch, time: view.time }),
                  ...(readiness ? { watchReadiness: readiness } : {}) },
                  installed: ctx.resolvedPolicy(s, installed, authored || installed, "installed"),
                  draft: draft ? ctx.resolvedPolicy(s, draft, next.directive.program,
                    next.policyChanged ? "draft-not-installed" : view.source.submitted ? "sealed" : "staged") : null };
              })() : facet === "summary" ? ctx.captainStatus(view, s, context.command || view.source.ownPending, true) : { ...s.captain, routing: s.officerRouting };
      if (["summary", "full", "policy", "policy-detail"].includes(facet)) {
        const lastIntervention = deps.CaptainOrders.lastIntervention(s, view.source.turnReport);
        const { program: proposedProgram, ...watchReview } = s.captain?.watchReview || {};
        data = { ...data,
          ...(facet !== "policy" ? { policyCard: data.policyCard || deps.CaptainOrders.compactPolicyCard(s.captain?.program ?? view.source.standingOrders, {
            installed: true, compilation: s.captain?.compilation, conversation: s.officerRouting?.available?.conversation,
            doctrineState: s.doctrineState ?? s.captain?.doctrineState }) } : {}),
          ...(lastIntervention ? { lastIntervention } : {}),
          ...(watchReview.status ? { watchReview: { ...watchReview,
            ...(watchReview.status === "proposal" ? { proposedProgram: JSON.stringify(proposedProgram) } : {}) } } : {}) };
      }
    }
    else return { handled: false };
    return { handled: true, data, comparison, grouped, payloadAssessment };
  }
  function inspectWorldFacet(view, req, ship, context) {
    const { args, kind, cursor, requestedFacet, facet, id, addressedReceiver, currentDraft, draftFacet, filter, contactReceiver, operationWindow } = req;
    let data, comparison, grouped, payloadAssessment;
    if (kind === "wakes") {
      if (view.scope !== "commander") throw ctx.error("kind", "Wake rules are private to the fleet commander.");
      const { wakeRules, commandLimits } = view.source;
      data = !wakeRules ? { available: false, reason: "Wake rules apply only in fixed planning." } : {
        wakeRules: ctx.clone(wakeRules),
        ...ctx.pick(commandLimits, ["midWindowWakesRemaining", "maxMidWindowWakes", "nextSyncAt"]),
        maxRules: WakeRules.MAX_RULES, minSeverity: WakeRules.SEVERITIES,
        catalog: WakeRules.catalog,
      };
    } else if (kind === "survey" && facet === "cargo") {
      data = ctx.cargoIntelligence(view, { id, cursor, baseline: context.baseline, scopeId: context.scopeId });
      if (!data && id !== undefined) {
        const failure = ctx.error("id", "Choose a delivered cargo track ID from survey facet cargo.");
        failure.issues[0].retry = { kind, facet };
        throw failure;
      }
      if (!data) data = { tracks: [], total: 0, omitted: 0, reason: "No delivered mobile evidence. Occupancy unknown." };
      if (data.omitted) data.next = { kind, facet, cursor: cursor + data.tracks.length, snapshotId: ctx.snapshot(view) };
    } else if (kind === "survey") {
      if (id && !view.bodies.some(b => b.id === id))
        throw ctx.error("id", "Choose a public body ID.", view.bodies.map(b => b.id));
      if (facet === "full" || facet === "history") data = id ? {
        ...(view.publicRelicSites?.length ? { publicSite: view.publicRelicSites.find(site => site.bodyId === id) || null } : {}),
        candidate: ctx.candidates(view).filter(c => c.bodyId === id), fix: ctx.fixes(view).filter(c => c.bodyId === id),
        evidence: view.relic.anchored?.bodyEvidence?.[id] ?? view.relic.bodyEvidence?.[id] ?? null, localSearch: view.relic.localSites?.[id] ?? null,
        operations: (view.relic.operations || []).filter(o => o.bodyId === id),
      } : { ...view.relic, ...(view.publicRelicSites?.length ? { publicRelicSites: view.publicRelicSites } : {}) };
      else {
        const bodies = view.bodies.filter(b => !id || b.id === id);
        if (id && !bodies.length) throw ctx.error("id", "Choose a public body ID.", view.bodies.map(b => b.id));
        data = bodies.map(b => ctx.surveyRow(view, b));
      }
    }
    else if (kind === "contact" && facet === "payload-risk") {
      if (view.scope !== "commander") throw ctx.error("facet", "Payload fleet exposure requires the commander’s delivered view.");
      const receiver = contactReceiver === null ? null : view.own.find(s => s.id === contactReceiver);
      if (contactReceiver !== null && !receiver) {
        const failure = ctx.error("shipId", "Choose an own receiving hull.");
        Object.assign(failure.issues[0], { code: "CONTACT_ADDRESS_UNAVAILABLE",
          recovery: "Inspect delivered addresses and use one of its own receiver IDs.",
          retry: { kind: "contact", facet: "addresses" } });
        throw failure;
      }
      let local;
      if (id && receiver) {
        const resolution = ctx.resolveReceiverContact(view, id, receiver.id, { localOnly: true });
        local = resolution.contact;
        const retry = { kind: "contact", shipId: receiver.id, facet: "addresses" };
        if (resolution.ambiguous) {
          const failure = ctx.error("id", "The requested receiver address is ambiguous.",
            resolution.candidates.length ? resolution.candidates.slice(0, 8) : undefined);
          Object.assign(failure.issues[0], { code: "CONTACT_ADDRESS_AMBIGUOUS", receiverId: receiver.id,
            ...ctx.referenceDetails(resolution), retry,
            recovery: "Choose an exact local ID. Shared lineage does not identify a unique hypothesis." });
          throw failure;
        }
        const lastKnown = !local && receiver.receivedIntel?.lastKnownContacts?.find(c =>
          c.id === resolution.lastLocalId && c.layer === (receiver.layer ?? 0) &&
          c.reason === "unsupported-hypothesis" && c.retiredAt <= view.time);
        if (lastKnown || local && ctx.contactState(view, local) === "stale") {
          const failure = ctx.error("id", "This receiver's delivered address is stale.", local ? [local.id] : undefined);
          Object.assign(failure.issues[0], { code: "CONTACT_ADDRESS_STALE", receiverId: receiver.id,
            evidenceAgeSeconds: ctx.contactAge(view, local || lastKnown), retry,
            recovery: "Inspect current receiver addresses. Fresh delivered evidence is needed for a new assessment." });
          throw failure;
        }
        if (!local) {
          const failure = ctx.error("id", "The requested receiver holds no delivered contact for this address.");
          Object.assign(failure.issues[0], { code: "CONTACT_ADDRESS_UNAVAILABLE", receiverId: receiver.id,
            ...(addressedReceiver && addressedReceiver !== receiver.id ? { path: "shipId" } : {}),
            ...ctx.referenceDetails(resolution), retry,
            recovery: "Inspect the requested receiver's own delivered addresses. An unavailable address is not evidence of absence." });
          throw failure;
        }
      } else if (id && !ctx.resolveReceiverContact(view, id).contact) {
        const resolution = ctx.resolveReceiverContact(view, id);
        const failure = ctx.error("id", "No unique delivered contact resolves this address.");
        Object.assign(failure.issues[0], { code: resolution.ambiguous ? "CONTACT_ADDRESS_AMBIGUOUS" : "CONTACT_ADDRESS_UNAVAILABLE",
          ...ctx.referenceDetails(resolution),
          retry: { kind: "contact", facet: "addresses" },
          recovery: "Inspect delivered addresses. An unavailable address is not evidence of absence." });
        throw failure;
      }
      const risks = ctx.payloadHypotheses(view, { receiver, contact: local }).filter(r =>
        !id || receiver || r.id === id || ctx.fleetPicture(view).rows.find(g => g.id === r.id)?.members.some(c => c.id === id));
      if (id) payloadAssessment = { status: risks.length ? "qualifying-risk" : "no-qualifying-risk",
        ...(local ? { receiverId: receiver.id, contactId: local.id, evidenceAgeSeconds: ctx.contactAge(view, local) } : {}) };
      data = risks.flatMap(r => (r.exposed.length ? r.exposed : [null]).map(exposed => ({
        ...ctx.pick(r, ["id", "contactId", "receiverId", "status", "evidence", "evidenceAgeSeconds", "assumption", "exposure"]), exposed })));
    }
    else if (kind === "contact") {
      const picture = view.scope === "commander" ? ctx.fleetPicture(view) : null;
      const stores = view.scope === "receiver" ? [view.source.intelligence || {}] :
        view.own.map(s => s.receivedIntel || {});
      const receiver = contactReceiver === null ? null : view.own.find(s => s.id === contactReceiver);
      if (contactReceiver !== null && !receiver) throw ctx.error("shipId", "For contacts, shipId names an own receiving hull.", view.own.map(s => s.id));
      const resolution = id ? ctx.resolveReceiverContact(view, id, contactReceiver) : null;
      if (resolution && !resolution.contact && !(facet === "addresses" && resolution.entries.length)) {
        const failure = ctx.error("id", resolution.ambiguous ? "Multiple delivered hypotheses resolve this address." :
          (receiver && addressedReceiver && receiver.id !== addressedReceiver ?
            "shipId conflicts with the receiver-qualified contact address; no shared delivered contact." :
            "No delivered contact resolves this address."));
        const details = ctx.referenceDetails(resolution);
        Object.assign(failure.issues[0], { code: resolution.ambiguous ? "CONTACT_ADDRESS_AMBIGUOUS" : "CONTACT_ADDRESS_UNAVAILABLE",
          ...details, alternatives: details.acceptedForms, recovery: "Choose an acceptedForms address or inspect contact facet:lookup.",
          retry: { kind: "contact", facet: "lookup", ...(receiver ? { shipId: receiver.id } : {}) } });
        throw failure;
      }
      const matches = resolution ? receiver && resolution.contact ? [resolution.contact] :
        [...new Set(resolution.entries.map(row => row.contact))] :
        receiver ? view.contacts.filter(c => ctx.receiverHoldsContact(view, receiver, c)) : view.contacts;
      const fleetAddress = ctx.parseReference(id)?.scope === "fleet";
      const group = resolution && !resolution.ambiguous && !receiver && fleetAddress && picture?.rows.find(g =>
        g.id === id || g.members.length === matches.length && g.members.every(c => matches.includes(c)));
      // A named fleet display group can be opened as a list of evidence, never
      // as permission to select one of its unqualified members for orders.
      const selected = group && !view.own.some(s => s.contactPictureOwnerId !== undefined) ? group.members : matches;
      data = facet === "addresses" ? selected.flatMap(c => {
        const receivers = resolution && !group ? resolution.entries.filter(row => row.contact === c).map(row => row.receiverId) :
          view.own.filter(s => (!contactReceiver || s.id === contactReceiver) && ctx.receiverHoldsContact(view, s, c)).map(s => s.id);
        if (!receivers.length) receivers.push(null);
        return receivers.map(receiverId => ({ receiverId,
        contactId: c.id, status: ctx.contactState(view, c), evidenceAge: ctx.contactAge(view, c),
        address: receiverId ? ctx.referenceAddress("receiver", receiverId, c.id) : null,
        inspect: { kind: "contact", id: c.id, ...(receiverId ? { shipId: receiverId } : {}), facet: "full" },
        designationEligible: c.weaponEvidence?.designationEligible === true }));
      }) :
        facet === "lineage" ? selected.flatMap(c => ["lineage", "lineageOrigins", "aliases", "mergedFrom"].flatMap(collection =>
          (c[collection] || []).map((value, index) => ({ contactId: c.id, receiverId: c.ownerId ?? c.receiverId ?? null,
            collection, index, value })))) :
        group && contactReceiver === null && facet === "full" ? selected.map(c => ({ ...(ctx.originalContacts.get(c) || c),
          ...ctx.presentAge(ctx.originalContacts.get(c) || c, c), receiverId: c.ownerId ?? c.receiverId ?? null })) :
        group && contactReceiver === null ? [{ ...ctx.fleetContactRow(view, group, false, Infinity), ...(group.representative.kind === "bearing" ?
          { rangeDiagnosis: ctx.bearingRangeDiagnosis(view, group.representative, { includeRanging: true }) } : {}) }] :
        !id && picture && contactReceiver === null && facet === "summary" ? ctx.trackPictureGroups(view).groups.map(g => ({
          ...ctx.fleetContactRow(view, g.representative, false, Infinity), likelySameObject: ctx.trackPictureRow(view, g).likelySameObject,
          members: { kind: "contact", id: g.representative.id, facet: "picture", snapshotId: ctx.snapshot(view) } })) :
        !id && picture && facet === "history" ? picture.rows.filter(c => c.status !== "current").map(c => ctx.fleetContactRow(view, c, false, Infinity)) :
        matches.filter(c => id || facet !== "summary" || ctx.contactState(view, c) === "current").map(c => {
        const row = facet === "full" ? { ...(ctx.originalContacts.get(c) || c), ...ctx.presentAge(ctx.originalContacts.get(c) || c, c) } : facet === "history" ? { ...(ctx.originalContacts.get(c) || c),
          evidenceAge: c.evidenceAge, stale: c.stale, status: c.status,
          ...(c.stale ? { retirement: { reason: ctx.finite(ctx.measurementEpoch(c)) ? "no-delivered-support-for-180s" : "measurement-epoch-unknown",
            at: ctx.finite(ctx.measurementEpoch(c)) ? ctx.measurementEpoch(c) + 180 : null, evidenceRetained: true } } : {}) } : ctx.contactRow(view, c);
        const diagnosed = id && facet !== "full" && c.kind === "bearing" ?
          { ...row, rangeDiagnosis: ctx.bearingRangeDiagnosis(view, c, { includeRanging: true }) } : row;
        if (facet === "full" && contactReceiver !== null &&
            (c.ownerId ?? c.receiverId) !== contactReceiver) {
          diagnosed.ownerId = diagnosed.receiverId = contactReceiver;
          delete diagnosed.fireControl;
        }
        return id && c.id !== id ? { ...diagnosed, resolution: { code: "CONTACT_ALIAS_RESOLVED", from: id, to: c.id,
          ...(contactReceiver !== null ? { receiverId: contactReceiver } : {}) } } : diagnosed;
      });
      if (facet === "history") data.push(...stores.flatMap(s => Object.values(s.retiredContacts || {}))
        .filter(c => !id || c.id === id || matches.some(m => m.id === c.supersededBy))
        .map(c => ({ ...c, status: "retired" })));
      if (facet === "full" || facet === "history") for (const row of data) {
        const crossFix = ctx.projectedCrossFix(row);
        if (crossFix) row.crossFix = crossFix;
        if (row.status !== "retired" && (row.stale || row.sweptClear) && !row.pinnedBy) row.pinnedBy = ctx.contactPins(view, row);
      }
      if (facet === "full") {
        const risks = ctx.payloadHypotheses(view);
        data = data.map(row => {
          const c = selected.find(c => c.id === row.id && (c.ownerId ?? c.receiverId) === (row.ownerId ?? row.receiverId));
          const risk = risks.find(r => r.contactId === row.id);
          return { ...row, ...(c && row.crossFix ? { rangeQualification: ctx.passiveRangeQualification(view, c) } : {}),
            ...(risk ? { payloadRisk: { status: risk.status, detail: { kind: "contact", id: row.id, shipId: risk.receiverId, facet: "payload-risk" } } } : {}) };
        });
      }
    }
    else if (kind === "region") {
      data = id ? view.contacts.filter(c => ctx.regionId(c) === id).map(c => ctx.contactRow(view, c)) : ctx.regions(view);
      if (id && !data.length) throw ctx.error("id", "Choose a delivered region ID.", ctx.regions(view).map(r => r.id));
    }
    else if (kind === "map" && facet !== "catalogue") {
      const s = view.source;
      const gateways = s.gateways || s.public?.gateways || [];
      const layers = s.layers || s.public?.layers || s.public?.layerScales?.map((scale, layer) => ({ layer, scale }));
      data = id ? [...view.bodies.filter(b => b.id === id), ...gateways.filter(g => g.id === id)] :
        facet === "bodies" ? view.bodies : facet === "gateways" ? gateways : facet === "layers" ? layers :
        { epoch: view.time, bodies: view.bodies,
          ...(view.publicRelicSites?.length ? { publicRelicSites: view.publicRelicSites } : {}),
          gateways: gateways.map(g => ctx.pick(g, ["id", "layer", "toLayer", "x", "y", "aperture"])), layers,
          ...(view.scope === "commander" ? { deploymentZones: s.deploymentZones } : {}),
          semantics: "Public ephemerides at epoch. Gateway records are layer-labelled endpoints, not direct cross-layer distances." };
      if (id && !data.length) throw ctx.error("id", "Choose a public body or gateway ID.",
        [...new Set([...view.bodies, ...gateways].map(o => o.id))]);
      if (facet === "summary" && view.scope === "receiver" && !id) {
        const layer = view.own[0]?.layer ?? 0;
        data.gateways = data.gateways.filter(g => Math.abs(g.layer - layer) <= 1);
        data.otherLayers = { tool: "inspect", arguments: { kind: "map", facet: "gateways" } };
      }
      if (facet === "summary") data = ctx.publicGeometry(data);
    }
    else if (kind === "evidence") {
      const received = view.scope === "receiver" ? view.source.intelligence || {} : {
        contacts: view.contacts, survey: view.relic, operations: view.relic.operations || [],
        bearings: view.relic.bearings || [], friendly: [], messages: [] };
      if (facet === "full") data = view.scope === "receiver" ? ctx.pick(view.source, ["version", "time", "own", "contacts", "intelligence",
        "fleetDirective", "bodies", "public", "knowledge", "standingOrders", "events", "hpLoss", "actions", "alerts", "urgent"]) :
        ctx.pick(view.source, ["matchId", "buildId", "side", "time", "turn", "phase", "own", "contacts", "relic", "events", "turnReport"]);
      else if (facet === "public") data = view.source.public || ctx.pick(view.source, ["rules", "costs", "physics", "gateways", "layers", "bodies"]);
      else if (facet === "actions") data = view.source.actions || [];
      else if (facet === "contacts") data = view.scope === "commander" ?
        ctx.fleetPicture(view).rows.filter(c => c.status === "current").map(c => ctx.fleetContactRow(view, c)) :
        view.contacts.filter(c => ctx.contactState(view, c) === "current").map(c => ctx.contactRow(view, c));
      else if (["bearings", "operations", "messages", "friendly", "survey"].includes(facet)) {
        data = received[facet] || (facet === "survey" ? {} : []);
        if (operationWindow && Object.keys(filter).length)
          data = data.filter(o => ctx.finite(o.receivedAt) && o.receivedAt >= (filter.since ?? -Infinity) &&
            o.receivedAt <= (filter.until ?? Infinity));
      }
      else data = ["contacts", "bearings", "operations", "messages", "friendly", "survey", "public", "actions"].map(facet => ({
        facet, count: Array.isArray(received[facet]) ? received[facet].length : null, next: { kind: "evidence", facet } }));
    }
    else if (kind === "events") {
      if (facet === "groups" || facet === "summary") { grouped = ctx.eventGroups(view, filter); data = grouped.groups; }
      else if (facet === "history" && id) {
        const group = ctx.groupedEvents(view, filter).find(g => g.id === id);
        if (!group) throw ctx.error("id", "Choose an event group from the addressed snapshot's groups facet.");
        const ids = new Set(ctx.filteredEvents(view, filter).map(r => r.eventId));
        data = group.members.filter(r => ids.has(r.eventId));
      } else data = facet === "report" && !Object.keys(filter).length ? {
        events: ctx.eventRecords(view).filter(r => r.source === "events").map(r => r.event),
        ...ctx.pick(view.source, ["turnReport", "rollout", "transitionFailure", "alerts", "urgent"]) } :
        ctx.filteredEvents(view, filter);
    }
    else if (kind === "board") {
      if (view.scope !== "commander") throw ctx.error("kind", "The fleet board requires a commander observation.");
      if (facet === "briefing") {
        if (id) throw ctx.error("id", "The game briefing addresses the current fleet, not an object ID.");
        return { kind, facet, snapshotId: ctx.snapshot(view), data: ctx.decisionBriefing(view, context) };
      }
      const board = ctx.situationBoard(view, context, true);
      data = facet === "threats" ? id ? board.sites.find(s => s.bodyId === id)?.enemyEvidence :
        board.sites.map(s => ({ bodyId: s.bodyId, hypotheses: s.enemyEvidence.length,
          inspect: { kind, id: s.bodyId, facet, snapshotId: ctx.snapshot(view) } })) :
        facet === "groups" ? id ? board.hullGroups.find(g => g.id === id)?.ships : board.hullGroups :
        id ? board.sites.find(s => s.bodyId === id) : board;
      if (id && !data) throw ctx.error("id", "Choose a public site or own hull-group ID.", [...board.sites.map(s => s.bodyId), ...board.hullGroups.map(g => g.id)]);
      if (!id && !["groups", "threats"].includes(facet)) data = {
        ...(view.source.phase === "planning" ? { overview: ctx.strategicOverview(view, context) } : {}), ...board,
        sites: board.sites.map(site => ({ ...site, enemyEvidence: site.enemyEvidence.slice(0, 2),
          ownTasks: site.ownTasks.slice(0, 4), ownCargo: site.ownCargo.slice(0, 4), ownLosses: site.ownLosses.slice(0, 4),
          omitted: { enemyEvidence: Math.max(0, site.enemyEvidence.length - 2),
            ownTasks: Math.max(0, site.ownTasks.length - 4), ownCargo: Math.max(0, site.ownCargo.length - 4),
            ownLosses: Math.max(0, site.ownLosses.length - 4) },
          threatPages: { kind, id: site.bodyId, facet: "threats", snapshotId: ctx.snapshot(view) } })),
        hullGroups: board.hullGroups.map(({ ships, ...group }) => group) };
    }
    else if (kind === "changes") {
      if (id) throw ctx.error("id", "Changes address a semantic baseline, not an object ID.");
      if (args.baselineId !== undefined && args.baselineId !== context.baseline?.snapshotId &&
          !(context.baseline === undefined && context.baselineStatus?.status === "unavailable")) {
        throw ctx.error("baselineId", "The requested baseline is not the retained previous publication.");
      }
      comparison = ctx.changes(ctx.semanticSnapshot(view, context), context.baseline, context);
      if (args.baselineId !== undefined) comparison.requestedBaselineId = args.baselineId;
      data = facet === "full" ? comparison.changes : {
        ...comparison,
        ...ctx.changeDigest(comparison, 6),
        next: comparison.total > 6 ? { kind, facet: "full", baselineId: comparison.baselineId, snapshotId: ctx.snapshot(view) } : null };
    }
    else if (kind === "rules") data = facet === "summary" && !id ? {
      topics: ctx.topics, next: { tool: "get_rules", arguments: { topic: "basics" } },
      facets: { tool: "inspect", arguments: { kind: "rules", facet: "facets" } } } : facet === "facets" ? Object.fromEntries(
      Object.entries(ctx.kindFacets).filter(([kind]) => view.scope === "commander" || ctx.receiverKinds.includes(kind))
        .map(([kind, values]) => [kind, values.filter(f => view.scope !== "receiver" || ctx.receiverFacets.includes(f))])) :
      rules(view, id || "basics");
    else return { handled: false };
    return { handled: true, data, comparison, grouped, payloadAssessment };
  }
  function finalizeInspectResponse(view, req, state, ship) {
    const { args, kind, cursor, requestedFacet, facet, id, addressedReceiver, currentDraft, draftFacet, filter, contactReceiver } = req;
    let { data, comparison, grouped, payloadAssessment } = state;
    if (facet === "deployment") data = view.scope === "commander" ? {
      plan: { ...view.source.plan, ships: view.source.plan?.ships?.map(({ systems, ...ship }) => ship) },
      arrival: ctx.publicGeometry(view.source.arrival), deploymentZones: ctx.publicGeometry(view.source.deploymentZones),
      appliedPositions: view.source.phase === "deployment" ? deps.Commands.deploymentPositions(view.source.plan, view.source.arrival)
        .map(ship => ctx.pick(ship, ["id", "layer", "x", "y", "vx", "vy"])) : null,
      beamLanes: ctx.sectorObstruction(view),
      costs: view.source.costs, ...ctx.assemblyBudget(view),
      meaning: view.source.phase === "deployment" ? "Editable unpurchased proposal, not deployed hardware." :
        "Original accepted deployment plan; current own inventory and orders may differ.",
    } : null;
    if (facet === "catalogue") {
      const source = view.source, editable = source.phase === "deployment" && !source.submitted;
      if (id) {
        const example = deps.Catalogue.get(id), cost = deps.Catalogue.cost(example, source.costs);
        data = { ...example, cost, ...(source.physics ? { profile: deps.Catalogue.profile(example, source.costs, source.physics) } : {}),
          ...(editable && cost === view.rules.budget && example.totalCost === view.rules.budget ?
            { plan: deps.Catalogue.instantiate(id, source.plan, { side: source.side, costs: source.costs, budget: view.rules.budget,
              phase: source.phase, submitted: source.submitted }),
            next: `Optional: assemble({snapshotId,action:"preset",doctrineId:"${id}"}), validate_draft, record fleet_fit, then seal_draft. The draft stays editable.` } :
            { meaning: "Public hardware reference only; loading requires unsealed deployment at this doctrine's exact designed budget. Never scaled." }) };
      } else data = deps.Catalogue.index(source.costs, view.rules.budget, source.physics).map(entry => ({ ...entry,
          next: { kind: "map", facet: "catalogue", id: entry.id } }));
    }
    if (view.scope === "receiver" && id && facet !== "full" && ["modules", "orders"].includes(kind)) {
      const own = view.own.find(s => s.id === id || s.inventory?.some(m => m.id === id)),
        installed = new Set((own.inventory || []).map(m => m.type));
      data = ctx.clone(data);
      if (data.systems) data.systems = Object.fromEntries(Object.entries(data.systems)
        .filter(([type]) => installed.has({ navigation: "drive", launch: "warhead" }[type] || type)));
      if (data.moduleOrders) {
        const missions = (own.inventory || []).filter(m => m.mission);
        if (view.source.standingOrders?.authority?.moduleMissions && missions.length) data.moduleOrders.reset = { tool: "stage_actions",
          arguments: { changes: missions.slice(0, 32).map(m => ({ action: "module", mission: { moduleId: m.id, kind: "reset" } })) } };
        else delete data.moduleOrders.reset;
      }
      (function clean(value) {
        if (!value || typeof value !== "object") return;
        if ((!value.strategy?.startsWith("sync") || !installed.has("laser")) && value.syncedLaserMission) delete value.syncedLaserMission;
        for (const [key, child] of Object.entries(value)) {
          if (child === -1e9) value[key] = null;
          else if (/heading|bearing|width|angle/i.test(key) && ctx.finite(child)) value[key] = Number(child.toFixed(4));
          else clean(child);
        }
      })(data);
    }
    if (kind === "evidence" && facet === "full") data = agentEvidence(data);
    const response = { schemaVersion: 1, snapshotId: ctx.snapshot(view), kind, ...(id ? { id } : {}), facet,
      ...(addressedReceiver ? { address: { requestedId: args.id, receiverId: addressedReceiver, requestedLocalId: ctx.parseReference(id).localId } } : {}),
      ...(facet !== requestedFacet ? { facetAlias: { requested: requestedFacet, used: facet } } : {}), data: data ?? null };
    if (kind === "officers" && facet === "current") {
      response.columns = officerCurrentColumns; response.at = view.time;
      response.meaning = "Installed own state and authored/effective/owner field rows. Pending command application is not installed or a later turn outcome; validate/seal first. Future captain triggers, combat and damage are unknown. Historical rejections belong to trace.";
      const start = data.findIndex(row => row[0].includes("/ field "));
      if (start >= 0) response.fields = { kind, ...(id ? { id } : {}), facet, cursor: start, snapshotId: ctx.snapshot(view),
        ...(currentDraft?.hash ? { draftHash: currentDraft.hash } : {}) };
      if (currentDraft) response.draft = { id: currentDraft.id, revision: currentDraft.revision, hash: currentDraft.hash };
    }
    if (draftFacet && currentDraft)
      response.draft = { id: currentDraft.id, revision: currentDraft.revision, hash: currentDraft.hash };
    if (kind === "officers" && facet === "trace") response.retention = {
      limit: 16, omitted: (ship().captain?.trace || ship().captainTrace)?.omitted || 0,
      meaning: "CURRENT table first; history newest first, coalesced reviews use latest time/inputs/clocks and retain firstAt. Program revisions do not coalesce. Omitted history is unknown, not absence." };
    if (kind === "officers" && facet === "trace") for (const [name, matches] of [
      ["current", r => r.record === "current-flight"], ["clocks", r => r.record.endsWith("-clock")]]) {
      const start = data.findIndex(matches);
      if (start >= 0) response[name] = { kind, id, facet, cursor: start, snapshotId: ctx.snapshot(view) };
    }
    if (kind === "officers" && facet === "trace") {
      response.current = { kind, id, facet: "current", snapshotId: ctx.snapshot(view) };
      response.history = { kind, id, facet, cursor: Math.max(0, data.findIndex(r => ["transition", "doctrine-log"].includes(r.record))), snapshotId: ctx.snapshot(view) };
    }
    if (kind === "contact" && view.scope === "commander") {
      response.counts = ctx.fleetPicture(view).counts;
      response.currentWindowSeconds = 10; response.staleAfterSeconds = 180;
      response.meaning = "Summary/groups include current ≤10 s and aging >10–180 s, labelled by measurement age; stale/unknown reports remain in history/full. Groups are delivered reports, not enemy hulls.";
      response.exactReceiverPages = { kind: "contact", facet: "full", snapshotId: ctx.snapshot(view) };
      response.history = { kind: "contact", facet: "history", snapshotId: ctx.snapshot(view) };
      if (facet === "picture") response.picture = ctx.pick(ctx.trackPicture(view, 0), ["total", "fleetReports", "receiverHypotheses", "unassessedAssociations", "meaning"]);
      if (facet === "payload-risk") {
        response.meaning = "Conditional incoming-payload evidence, not target eligibility or proof of safety. An empty result means no qualifying risk rows in this scope.";
        if (payloadAssessment) response.assessment = payloadAssessment;
      }
    }
    if (kind === "flight" && facet === "routes") {
      const route = ctx.publicRoutes(view, ship(), args.bodyId || ctx.active(ship()).bodyId);
      response.estimate = ctx.pick(route, ["shipId", "bodyId", "epoch", "speed", "status", "reason", "assumptions"]);
    }
    if (Array.isArray(data) && view.scope === "commander" && !id && (kind === "contact" && ["lookup", "summary", "groups"].includes(facet) ||
      kind === "evidence" && facet === "contacts") && data.length > 48) {
      const all = data;
      data = all.slice(0, 48);
      const cohorts = new Map(), picture = new Map(ctx.fleetPicture(view).rows.map(g => [g.id, g]));
      for (const row of all.slice(48)) {
        const group = picture.get(row.id), key = `${group?.status ?? row.status}:${group?.representative.kind ?? row.kind}`;
        if (!cohorts.has(key)) cohorts.set(key, { status: group?.status ?? row.status, kind: group?.representative.kind ?? row.kind,
          reports: 0, receiverHypotheses: 0 });
        const cohort = cohorts.get(key); cohort.reports++;
        cohort.receiverHypotheses += row.likelySameObject?.receiverHypotheses ?? group?.receiverHypotheses ?? 1;
      }
      response.indexCoverage = { shownReports: data.length, totalReports: all.length, omittedReports: all.length - data.length,
        omittedCohorts: [...cohorts.values()],
        receiverHypotheses: view.contacts.length, coalescing: "shared lineage plus display-only overlapping estimates; not enemy hull counts or targeting aliases",
        lossless: { kind: "contact", facet: "full", snapshotId: ctx.snapshot(view) } };
    }
    if (Array.isArray(data)) {
      const items = []; let next = cursor;
      while (next < data.length && items.length < (facet === "routes" ? 3 : grouped ? 8 : 16)) {
        items.push(data[next]);
        if ((["schedules", "defence", "defense", "departure", "effective-orders", "trace", "doctrine", "captain-timeline", "effective-captain", "current", "lookup", "picture", "apertures", "noise", "cues"].includes(facet) ? ctx.bytes(items) > (facet === "picture" ? 2400 : 2800) :
          kind === "changes" ? ctx.bytes(items) > 10000 : JSON.stringify(items).length > 10000) && items.length > 1) { items.pop(); break; }
        next++;
      }
      response.data = items; response.total = data.length;
      if (kind === "events" || kind === "changes") response.omitted = Math.max(0, data.length - next);
      response.next = next < data.length ? { kind, ...(id ? { id } : {}), facet, cursor: next, ...filter,
        ...(facet === "routes" ? { bodyId: args.bodyId || ctx.active(ship()).bodyId, snapshotId: ctx.snapshot(view) } : {}),
        ...(kind === "events" || kind === "changes" || kind === "board" || kind === "contact" || ["schedules", "defence", "defense", "departure", "effective-orders", "trace", "doctrine", "captain-timeline", "effective-captain", "current", "noise", "cues"].includes(facet) ? { snapshotId: ctx.snapshot(view) } : {}),
        ...(contactReceiver ? { shipId: contactReceiver } : {}),
        ...(draftFacet && currentDraft?.hash ? { draftHash: currentDraft.hash } : {}),
        ...(kind === "changes" && comparison.baselineId ? { baselineId: comparison.baselineId } : {}) } : null;
    } else response.next = data?.next ?? null;
    if (grouped) Object.assign(response, ctx.pick(grouped, ["warnings", "warningGroups", "omittedWarningGroups", "records", "omittedRecords", "meaning"]));
    if (kind === "events") {
      response.filter = filter;
      if (facet === "report" && Object.keys(filter).length) response.representation = "filtered-raw-records";
      response.coverage = { matchingRecords: ctx.filteredEvents(view, filter).length, retainedRecords: ctx.eventRecords(view).length,
        earlierOmittedNotices: view.source.turnReport?.omittedNotices ?? 0,
        meaning: "Delivered retained records only; duplicate sources may describe one incident. Counts are not casualties." };
      response.exactReport = { kind: "events", facet: "report", snapshotId: ctx.snapshot(view) };
    }
    if (kind === "contact" && facet === "apertures") response.meaning =
      "Own module returns and freshest receiver evidence are separate; other-hypothesis is not an alias. Current standing gate uses localId (engaged target); addressedLocalId may differ. setBy is applied; conditionalWriters may change later. Explicit groups shadow hull settings.";
    if (comparison && facet === "full") response.comparison = ctx.pick(comparison, ["status", "reason", "baselineId", "coverage", "omittedCurrentRows", "omittedBaselineRows"]);
    if (!view.own.length && view.scope === "commander" && view.source.phase === "deployment" &&
        ["ship", "flight", "modules", "orders", "officers"].includes(kind)) {
      response.meaning = "No deployed hulls. The assembly template is an editable proposal, not owned hardware.";
      response.assembly = { tool: "inspect", kind: "map", facet: "deployment" };
    }
    return response;
  }
  function inspect(view, args = {}, context = {}) {
    const req = parseInspectRequest(view, args, context);
    const { id } = req;
    if (req.kind === "squadron") {
      const active = view.source.squadrons || [];
      const staged = (context.command ?? view.source.ownPending)?.squadrons || [];
      const mutationId = row => row.createId ?? row.id ?? row.squadron?.id;
      const snapshotId = ctx.snapshot(view), base = { kind: "squadron", facet: req.facet, snapshotId };
      if (id !== undefined) {
        const installed = active.find(row => row.id === id);
        const draft = staged.filter(row => mutationId(row) === id);
        if (!installed && !draft.length) throw ctx.error("id", "Choose an installed or staged own squadron ID.");
        return { ...base, id, data: { active: installed ?? null, staged: draft } };
      }
      const rows = [...active.map(({ id, name, leaderId, activePhase, enabled, members, status, blocks }) =>
        ({ id, name, leaderId, activePhase, enabled, memberCount: members.length,
          ...(blocks?.some(b => b.type === "custom") ? { customBlocks: blocks.filter(b => b.type === "custom")
            .map(b => ({ id: b.id, name: b.params.name, config: b.params.config })), customErrors: status?.customErrors } : {}),
          ...(status?.escalationHold ? { escalationHold: status.escalationHold } : {}) })),
      ...staged.map(row => ({ id: mutationId(row), op: row.op ?? row.kind, name: row.name ?? row.squadron?.name,
        phase: row.phase ?? row.activePhase ?? row.squadron?.activePhase }))];
      const next = req.cursor + 8;
      return { ...base, data: { activeCount: active.length, stagedCount: staged.length, rows: rows.slice(req.cursor, next) },
        next: next < rows.length ? { ...base, cursor: next } : null };
    }
    const ship = () => {
      const value = view.own.find(s => s.id === id);
      if (!value && view.scope === "commander" && view.source.phase === "deployment") {
        const failure = ctx.error("id", "No deployed hull has this ID; the assembly template is not a ship.");
        failure.issues[0].recovery = "Use inspect({kind:'map',facet:'deployment'}) for the editable assembly template, then draft_edit and validate_draft.";
        throw failure;
      }
      if (!value) throw ctx.error("id", "Choose a visible own ship ID.", view.own.map(s => s.id));
      return value;
    };
    let state = inspectTacticalFacet(view, req, ship, context);
    if (!state.handled) state = inspectUnitFacet(view, req, ship, context);
    if (!state.handled) state = inspectWorldFacet(view, req, ship, context);
    return finalizeInspectResponse(view, req, state, ship);
  }
function agentEvidence(observation) {
    // Keep delivered evidence intact; this ledger only suppresses duplicate radio
    // deliveries and is not an observation. Never mutate the persisted snapshot.
    const copy = ctx.clone(observation);
    const own = Array.isArray(copy?.own) ? copy.own : copy?.own ? [copy.own] : [];
    for (const ship of own) if (ship.receivedIntel) {
      delete ship.receivedIntel.seen;
      delete ship.receivedIntel.surveyDirty;
    }
    return copy;
  }
function compactAgentObservation(observation) {
    const receiver = !Array.isArray(observation.own) && !!observation.own;
    const view = receiver ? ctx.captain(observation) : ctx.commander(observation);
    const state = ctx.situation(view);
    return { ...state, orderStatus: ctx.orderStatus(view, view.source.ownPending || {}), representation: "compact-agent-observation",
      navigation: state.ships.map(row => {
        const ship = view.own.find(s => s.id === row.id);
        return { ...ctx.pick(ship, ["id", "layer", "x", "y", "vx", "vy"]), referenceEpoch: view.time,
          model: "instantaneous-own-state; future motion requires numerical forecast",
          controlProgram: ship.flight ?? { mode: "coast" },
          ...(ship.flightProgress ? { stage: ctx.pick(ship.flightProgress, ["index", "status", "startedAt"]) } : {}),
          omitted: { trailPoints: ship.trail?.length || 0 },
          history: { kind: "flight", id: ship.id, facet: "history" } };
      }),
      evidenceAccess: { inspect: { kind: "evidence", facet: "full" },
        meaning: "Exact delivered evidence is available by explicit inspection/pages. Internal delivery-dedup bookkeeping is not evidence." },
      mapAccess: { kind: "map", facet: "bodies" },
      omittedEvidence: {
        ownTrails: view.own.reduce((n, s) => n + (s.trail?.length || 0), 0),
        receiverStores: view.own.filter(s => s.receivedIntel).map(s => ({ shipId: s.id,
          collections: Object.fromEntries(["contacts", "bearings", "operations", "messages", "friendly"].map(key =>
            [key, Object.keys(s.receivedIntel[key] || {}).length])) })),
        ...(receiver ? { bearings: observation.intelligence?.bearings?.length || 0 } :
          { bearings: observation.relic?.bearings?.length || 0 }),
        surveyHistory: evidenceHistoryCounts(view.relic),
        contactObservations: view.contacts.reduce((n, c) => n + (Array.isArray(c.observations) ? c.observations.length : 0), 0),
      } };
  }
function evidenceHistoryCounts(survey) {
    const counts = new Map();
    const visit = (value, path) => {
      if (!value || typeof value !== "object") return;
      if (Array.isArray(value)) { for (const child of value) visit(child, [...path, "*"]); return; }
      for (const [key, child] of Object.entries(value)) {
        const next = [...path, key];
        if (Array.isArray(child) && ["bearings", "rays", "tracklets", "observations"].includes(key)) {
          const id = JSON.stringify(next);
          counts.set(id, (counts.get(id) || 0) + child.length);
          if (key !== "tracklets") continue;
        }
        visit(child, next);
      }
    };
    visit(survey, []);
    return [...counts].map(([path, count]) => ({ path: JSON.parse(path), count }));
  }
    return {
      agentEvidence, captainClocks, captainOrderTimeline, captainTimeline, compactAgentObservation,
      defencePatch, defenceSummary, defenceTable, defenceWarnings, effectiveSchedules,
      evidenceHistoryCounts, inspect, officerCurrentColumns, officerCurrentRows, reflexWarnings,
      rules, tacticsGuide,
    };
  }
  return { create };
});
