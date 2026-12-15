(function () {
  "use strict";
  const PRESET_ID = "relic-tutorial-v1", AI_CAPTAINS_ID = "drill-captains-ai-v1", VERSION = 1, FLEET_NAME = "Drill Wing";
  const MISSILE_DEFENSE_ID = "drill-missile-defense-v1", MISSILE_ATTACK_ID = "drill-missile-attack-v1";
  const FOLD_SPACE_ID = "drill-fold-space-v1";
  const combatThreatDrill = id => id === "drill-shields-weapons-v1" || id === "drill-captains-v1" || id === AI_CAPTAINS_ID;
  const { moduleSettings } = typeof module === "object" && module.exports ?
    require("./play-commands-core.js") : globalThis.CbeamsPlayCommandsCore;
  const STAFF_ORDER_REQUEST = "Draft a two-ship screen: Vanguard holds the approach, Skirmisher covers the north flank. Range east, weapons free; withdraw at twenty percent hull damage.";
  const SCENARIO_CONFIG = Object.freeze({ seed: 1548, relicSeed: 1548, rulesVersion: 21, budget: 125,
    relicCount: 1, victoryTarget: 1, arrivalScenario: "fold-arrival", objectiveVisibility: "public-v1",
    decisionCadence: "fixed-planning", planningClock: null });
  const formation = [
    ["Extractor", { drive: 16, sensor: 1 }, false],
    ["Laser Escort", { drive: 19, laser: 4, shield: 2, sensor: 2 }, false],
    ["Probe 1", { drive: 9, sensor: 2 }, true],
    ["Probe 2", { drive: 9, sensor: 1 }, false],
    ["Breach Dart", { drive: 12, warhead: 4, sensor: 1 }, false],
    ["Jammer/Decoy", { drive: 13, deceiver: 4, sensor: 1 }, false],
  ];
  function SUGGESTED_FLEET(publicSystem) {
    const { layer, bearing, heading, speed, ships } = publicSystem.plan;
    const defaults = ships[0].systems;
    return { layer, bearing, heading, speed, ships: formation.map(([name, modules, active], i) => ({
      id: `${publicSystem.side || "a"}-drill-${i + 1}`, name, modules: { ...modules },
      offset: (i - 2.5) * 15000, systems: { ...structuredClone(defaults), sensor: { ...defaults.sensor, active } },
    })) };
  }
  const wakeNote = "Wake rules control which events pause your turn between 600 s sync points. Use the commit-bar bell, a ship or site menu, or Adjutant.";
  const lessons = [
    ["fit-deploy", "Fit & Deploy", "fleetBuilder", ["Capture rig", "Deployed"],
      ["Adjutant is open bottom-left: click the highlighted Live voice headset or press V to talk anytime, or type to ask questions, ping controls, or draft orders. Open ? Help & shortcuts in the top-right for the command reference.",
        "Fit a Capture rig onto Extractor: drag Capture from the palette onto Extractor, or click Extractor then click Capture. Check the arrival vector, then click Deploy fleet."],
      "Welcome to Ember Watch, Admiral. I am Adjutant, your AI staff officer. Click the highlighted headset or press V to talk with me live anytime, type in my panel, or click the highlighted question mark top-right for controls and shortcuts. First task: Drill Wing's Extractor needs a capture rig. Drag the highlighted Capture module onto Extractor, or click Extractor and then click Capture. Check the arrival vector, then click Deploy fleet."],
    ["chart-transit", "Chart a Transit", "gateway", ["Crossing forecast", "Transit observed"],
      ["Folded layers are connected by public gateways.", "A dashed draft crossing is a forecast, not an accepted transit."],
      "Fleet deployed. The target site lies inward through the gateway network. Plot a transit course through the gate and inspect the dashed preview."],
    ["brief-seal", "Brief Captains & End Turn", "captainProgram", ["Presets", "Directives", "Turn ended"],
      ["Use the captain control on each ship strip to review the preset and brief intent, awareness, rules of engagement and withdrawal.",
        wakeNote,
        "Only End Turn commits orders."],
      "Before ending your first turn, review your captains' standing programs and directives so they can react in-turn. Then click End Turn.", wakeNote],
    ["fix-contact", "Fix a Contact", "sensorAim", ["Bearing", "Range"],
      ["A bearing alone gives no range. Drag the sensor handle to cue it; use Active on the ship strip to transmit.", "Separate passive receivers can cross-fix a signal; an active return can measure range directly."],
      "A bearing line gives direction, not distance. Cross two passive lines for a silent fix, or cue an active sensor to range the contact directly."],
    ["delegate-engage", "Delegate & Engage", "weapons", ["Own engagement or reaction"],
      ["Use delivered evidence and clear lines of sight. Terminal strike arming uses fresh local range.", "Review own firing, jamming and captain responses in the resolved window."],
      "Contacts in range. Weapons are free with clear line of sight; warheads arm inside a hundred kilometers on a fresh fix. Review resolved turns with the time scrubber."],
    ["survey-extract", "Survey & Extract", "objectives", ["Site surveyed", "Cargo aboard", "Extracted"],
      ["Public site knowledge qualifies the survey, not current occupancy.", "Work in the capture band, then carry the relic out of the system."],
      "Task the Extractor to the site to survey, excavate, and couple the relic. Once aboard, clear the outer boundary to extract."],
  ];
  const MILESTONES = Object.freeze(lessons.map(([id, title, pingTarget, chips, conceptNotes, caption, cardNote]) =>
    Object.freeze({ id, title, clipId: `tutorial-${id}`, pingTarget, chips: Object.freeze(chips),
      conceptNotes: Object.freeze(conceptNotes), caption, ...(cardNote && { cardNote }) })));
  const COMPLETE = Object.freeze({ clipId: "tutorial-complete",
    caption: "Relic extracted. Qualification complete, Admiral. Open the post-match replay to compare your sensor fixes against ground truth." });
  const STEP_IDS = Object.freeze(MILESTONES.map(step => step.id));
  const BLOCKER_CODES = Object.freeze(["NO_CAPTURE_HULL", "MISSING_CAPTURE_MODULE",
    "DRILL_HULL_LOST", "DRILL_DRIVES_LOST", "DRILL_MODULES_LOST"]);
  const FOLD_TRANSIT_REFS = Object.freeze(["gateway-transit", "descend-normal-space", "crash-transit"]);
  const EVIDENCE_REFS = Object.freeze(["deployment", "gateway-forecast", ...FOLD_TRANSIT_REFS, "captain-seal",
    "bearing-only", "passive-triangulation", "active-cue", "ranged-contact", "captain-reaction", "combat-fire",
    "active-jam", "terminal-arming", "site-survey", "cargo-aboard", "extraction",
    "flank-maneuver", "flank-sensor", "directional-concealment", "rally-line", "shield-bearing",
    "navigation-burn", "modules-separated", "local-fleet-joined", "groups-merged", "screen-held",
    "staff-draft", "watch-briefing", "defence-ready", "point-defence", "all-warheads-neutralized",
    "strike-prepared", "terminal-strike-sealed", "terminal-impact"]);
  const live = (hull, type) => Array.isArray(hull.inventory) ?
    hull.inventory.some(m => m.type === type && m.alive !== false && m.hp > 0) : hull.modules?.[type] > 0;
  const ranged = c => c.kind !== "bearing" && (Number.isFinite(c.range) ||
    Number.isFinite(c.x) && Number.isFinite(c.y));
  const bearing = c => !ranged(c) && (c.kind === "bearing" || Number.isFinite(c.bearing));
  const rangeSource = c => c?.channel === "passive-cross-fix" || c?.provenance?.kind === "passive-cross-fix" ?
    "passive-triangulation" : c?.channel === "targeter" || Number.isFinite(c?.codedDelay) ? "active-cue" :
      c ? "ranged-contact" : null;
  const timeOf = c => c.deliveredAt ?? c.receivedAt ?? c.epoch;
  const arena = Object.freeze({ layer: 0, x: 2500000, y: 2500000 });
  const NAV_REGROUP_ID = "drill-nav-regroup-v1";
  const NAV_REGROUP_STARTS = Object.freeze({
    Pathfinder: Object.freeze({ x: 0, y: 0 }),
    Tender: Object.freeze({ x: -350, y: 0 }),
  });
  const maxCloakArcDegrees = 90, blockadeAimLimit = 105 * Math.PI / 180, minSplitHeading = 25 * Math.PI / 180;
  const drillConfig = { seed: 1548, relicSeed: 1548, rulesVersion: 21, budget: 125,
    decisionCadence: "standard", planningClock: null };
  const DRILL_COMPLETE = Object.freeze({ clipId: "drill-complete",
    caption: "Simulation complete, Admiral. Proceed to the next exercise or run this one again." });
  const foldSpaceName = "Fold Space & Layer Transit";
  const foldSpaceObjective = "Move Courier from Layer 2 through two public gateways to normal space, then emergency-translate Outrider without a gateway.";
  function drill(id, title, executionWindow, turns, summary, steps, geometry = {}) {
    return Object.freeze({ id, title, summary, predeployed: true, turns: Object.freeze(turns),
      complete: DRILL_COMPLETE,
      config: Object.freeze({ ...drillConfig, executionWindow }),
      arena, ...geometry, milestones: Object.freeze(steps.map(([id, title, clipId, caption, conceptNotes]) =>
        Object.freeze({ id, title, clipId, caption, conceptNotes: Object.freeze(conceptNotes), chips: Object.freeze([title]) }))) });
  }
  const CURRICULUM = Object.freeze([
    drill(NAV_REGROUP_ID, "Navigation & Fleet Regrouping", 120, [2, 3],
      "Plot a short burn for Pathfinder and separate a powered detachment from Tender. Then rendezvous with Pathfinder and dock to combine the two hulls.", [
      ["burn-plotted", "Burn executed", "drill-nav-burn",
        "Welcome, Admiral. I am Adjutant. Click the highlighted headset or press V anytime to talk with me live, ask questions, or have me draft orders for you. First, let's move Pathfinder without leaving Tender behind. Hold Control, or Command on a Mac, and drag from Pathfinder to plot a burn. Try ten percent thrust. That keeps speed and drive emissions low. Drag the amber end handle, or click the delta V chip, to set about twenty seconds. Keep the dashed track inside the arena so the detachment can catch up.",
        ["Click the highlighted Live voice headset or press V anytime to talk with Adjutant live, ask questions, or draft orders.",
          "Ctrl/Cmd+drag from Pathfinder, or select it and open Flight. Try 10% thrust for about 20 s.",
          "Drag the amber end handle or click Δv to adjust duration. Keep the dashed track inside the arena."]],
      ["hull-separated", "Hull separated", "drill-nav-separate",
        "Tender can send some of its modules ahead as a ship of their own. Select Tender and open Regroup, or press R. Drag two drives and the sensor into one new hull so the detachment has thrust and eyes. You can give the draft hull orders now. When you end the turn, the split takes effect.",
        ["Open Regroup on Tender. Move two drives and the sensor into one new hull. Give the draft hull orders or choose Continue remaining, then End Turn."]],
      ["fleet-rendezvous", "Velocity matched", "drill-nav-rendezvous",
        "Select the detachment and right-click Pathfinder. Choose Rendezvous to close the gap and match velocity while keeping the hulls separate. Once they couple, you can transfer individual modules between them. If you mean to combine both ships, choose Dock and Merge instead. That also counts as a rendezvous.",
        ["From the detachment, right-click Pathfinder → Rendezvous. Once coupled, Transfer modules moves individual modules. Dock & merge also counts."]],
      ["hulls-docked", "Hulls docked", "drill-nav-dock",
        "Now bring the detachment into Pathfinder's hull. Select the detachment, right-click Pathfinder, and choose Dock and Merge. Check that Pathfinder is the destination and end the turn. Once they dock, you'll find both inventories on one ship.",
        ["From the detachment, right-click Pathfinder → Dock & merge, then End Turn."]],
    ], { initialViewRadius: 400 }),
    drill(FOLD_SPACE_ID, foldSpaceName, 600, [3], foldSpaceObjective, [
      ["gateway-transit", "Transit a gateway from Layer 2 to Layer 1", "drill-fold-space-gateway",
        "Space has three stacked layers. Layer Two compresses distances sixteen times and Layer One compresses them four times, so fleets cross the star system fast through fold space. Select the ship named Courier on the map, then right-click the nearby gateway to order Transit into Layer One, and end the turn. Gateways have no speed limit and preserve your velocity.",
        ["Fold layers: Layer 2 is 16× compressed, Layer 1 is 4× compressed, and Layer 0 is normal space where planets, moons, and relics live.",
          "Same-layer isolation: sensors, beams, and collisions stay within one layer. Gateways connect adjacent layers with no speed limit and preserve local velocity.",
          "Layer navigation: use the L2 / L1 / L0 layer stack (keys 1–3) or double-click any gateway to jump directly to its paired aperture."]],
      ["descend-normal-space", "Descend through Layer 1 into normal space", "drill-fold-space-normal",
        "Courier crossed into Layer One with its speed intact and all drives healthy, while local distances expanded four times. Switch to Layer One with the layer stack or by double-clicking the gateway, plot Courier through the gateway down to Layer Zero, and end the turn. Only Layer Zero holds planets, moons, and relics.",
        ["Multi-layer transit: gateways connect adjacent layers only (Layer 2 ↔ Layer 1 ↔ Layer 0). You can chain multiple Transit legs in one flight sequence.",
          "Relic restriction: once a vessel carries a relic on Layer 0, it cannot translate by gateway or crash—it must escape across normal space."]],
      ["crash-transit", "Emergency-translate Outrider without a gateway", "drill-fold-space-crash",
        "Public gateways are fast and safe, which also makes them predictable choke points. Switch back to Layer Two, select Outrider, open Orders and choose Emergency translation to drop directly into Layer One without a gateway, then end the turn. Watch how the jump immediately burns out half of Outrider's drives.",
        ["Crash translation: jumps anywhere to an adjacent layer immediately, bypassing camped gateways, at the cost of ablating half of live drives rounded up.",
          "No automatic fallback: if a ship loses all drives before reaching a gateway, translation fails rather than crashing automatically."]],
    ], {
      name: foldSpaceName, subtitle: "Layer compression, public gateways, and emergency crash translation.",
      objective: foldSpaceObjective, duration: "3 turns",
      arena: Object.freeze({ layer: 2, x: 64000, y: 3000 }), initialViewRadius: 11000,
      focusGateways: Object.freeze(["gate-1-2-0-0"]),
      complete: Object.freeze({ clipId: "drill-fold-space-complete", title: "Fold space drill complete",
        caption: "Well done. You crossed from deep fold to normal space through public gateways and tested an emergency crash jump without one. Remember that ships carrying a relic can never translate, so plan your Layer Zero escape before you capture." }),
    }),
    drill("drill-sensors-v1", "Sensor Localization", 120, [1, 2],
      "Compare passive bearings and learn two ways to fix range: separate your scouts or send a coded active pulse.", [
      ["bearing-observed", "Bearing observed", "drill-sensors-bearing",
        "A passive sensor listens without sending a pulse. Look for one arc and an unlit dot. From one scout you get the direction, but no distance. An active sensor, with three waves and a lit dot, can range from one ship. The trade-off is that an enemy can hear your beam well beyond echo range and get a bearing up to eight times sharper. Compare the scouts' bearings, or end the turn to give them time to listen.",
        ["Passive: one arc, unlit dot, bearing only from one scout. Active: three waves, lit dot, coded range at the cost of a detectable pulse."]],
      ["ranged-fix", "Range fixed", "drill-sensors-fix",
        "You have direction. To work out distance without giving away your scouts, Control-drag, or Command-drag on a Mac, to burn one scout across the line of sight. A wider baseline gives the two passive bearings room to cross. For a tighter fix from one ship, aim its sensor along the bearing and turn on Active for a coded echo. At forty-five degrees you've reached eight times gain. A narrower beam just covers less sky. Anyone listening can hear that pulse well beyond echo range.",
        ["Burn one scout across the line of sight to widen the baseline for a silent cross-fix.",
          "Or use a coded active echo: aim along the bearing and narrow to 45° for 8× gain."]],
    ], { initialViewRadius: 800 }),
    drill("drill-flank-cloak-v1", "Flanking a Cloak", 120, [1, 2],
      "Flank a directional cloak and combine two passive bearings without giving away your position.", [
      ["flank-maneuver", "Flank maneuver", "drill-flank-maneuver",
        "Vanguard is looking straight into the target's cloak. The deceiver suppresses emissions along that search axis, so listening harder from the same spot won't help much. Leave Vanguard there for reference. Hold Control, or Command on a Mac, and drag Outrider north to plot a burn across the axis. End the turn so Outrider can listen from outside the cone.",
        ["Leave Vanguard on axis. Ctrl/Cmd+drag Outrider north to listen from outside the cloak."]],
      ["cloak-spotted", "Passive cross-fix", "drill-flank-crossfix",
        "Bring Far Probe into the search. Keep its sensor passive, point it northeast, and drag the arc edge to forty-five degrees. That gives you the full eight times gain without sending a ping. The target's faint signal may be enough from this angle. When both receivers have a usable bearing, look for a passive cross-fix. Expect more uncertainty than you'd get from a close active echo.",
        ["Aim Far Probe's passive sensor northeast at 45° for 8× gain. Look for a cross-fix from two passive receivers."]],
    ], { searchBearing: 0, initialViewRadius: 5000 }),
    drill("drill-blockade-v1", "Running the Blockade", 120, [2, 4],
      "The off-axis probes can fix both pickets. Point Courier's deceivers at the pickets independently and coast to keep drive emissions low. Cross the rally line without taking a hit.", [
      ["cloak-aimed", "Cloak aimed", "drill-blockade-cloak",
        "Courier's deceivers can hide signature bands inside a Conceal cone, project fake emissions, or jam an enemy receiver with noise. Select Courier and drag each dim E W stub onto a different picket to turn on Conceal and track it. If you see times two on a shared handle, click it or Alt-drag to split the modules. Drag each arc edge to ninety degrees or less. A narrower cone concentrates more power on that picket. Right-click a handle or open E W on the ship strip to change modes or choose bands. Leave Courier coasting so drive emissions don't give you away.",
        [`Drag each dim EW stub to a separate picket. If grouped, click ×2 or Alt-drag to split. Narrow both cones to ${maxCloakArcDegrees}° or less.`,
          "Right-click a handle or open EW to change modes or bands. Keep Courier coasting."]],
      ["blockade-cleared", "Blockade cleared", "drill-blockade-clear",
        "Both cloaks are aimed now. Courier is coasting with its drive off, and each picket is looking into a Conceal cone. You can check Hypothetical Observer to see how far away someone could hear Courier. Keep your distance. If you stray too close, active radar can still get an echo through the cloak. Leave the course alone and end the turn to slip past the rally line, six hundred kilometres east of the arena centre, without taking a hit.",
        ["Keep Courier coasting to the rally line, 600 km east. Check Hypothetical Observer for passive range; active radar can still get an echo."]],
    ], { picketSector: 0, rallyLine: Object.freeze({ x: arena.x + 600, direction: "east" }) }),
    drill("drill-shields-weapons-v1", "Shields & Fire Control", 60, [1, 2],
      "Track Corsair with Aegis's amber shield. It opens for your own laser pulses by default. Click Target, then Corsair, to prioritize fire.", [
      ["shield-angled", "Shield angled", "drill-shields-angle",
        "Drag Aegis's amber shield handle onto Corsair to track incoming fire. The shield opens automatically for your own laser pulses. Choose Steady only if you want unbroken cover even when it blocks your shot. You can narrow the arc to block a heavier hit.",
        ["Drag Aegis's amber shield handle onto Corsair. Sync opens for your own laser pulses; Steady can block them."]],
      ["weapons-engaged", "Weapons engaged", "drill-shields-fire",
        "Click Target on Aegis's ship strip, then click Corsair on the map. You can also drag Target onto Corsair. That sets your firing priority. Weapons start free, so Aegis fires as soon as it has a clear shot. Or order Dart to strike a fresh ranged contact and arm on the terminal approach.",
        ["Click Target, then Corsair, or drag Target onto Corsair. Weapons start free."]],
    ]),
    drill("drill-captains-v1", "Captain Reflexes & Orders", 60, [2, 3],
      "Give Sentinel a shield reflex and Surveyor a fallback. Seal the orders, then review what happened under fire.", [
      ["program-configured", "Program configured", "drill-captains-program",
        "Both commanders seal before either fleet moves. The turn runs for 60 to 300 seconds without a planning pause. Your ships follow sealed orders unless you authorize a captain response. Set Shield on fire for Sentinel and Evade and shield for Surveyor. You can set a damage threshold for Surveyor instead. A reflex runs the response you chose. It ignores typed notes. End the turn and listen for both captains.",
        ["Sentinel: Shield on fire or Hold site & defend.", "Surveyor: Evade & shield. Seal both orders."]],
      ["captain-reacted", "Captain reacted", "drill-captains-review",
        "Scrub back to the Captain badge beside Sentinel. The first beam gave the captain a bearing. The captain turned the shields to face it and left them in sync with the lasers. The banks open for Sentinel's own pulses, then close for the next incoming shot. Find the captain's decision and Sentinel's return fire in the Turn Log.",
        ["Find the Captain badge in playback. Check the Turn Log for the decision, shield blocks, and laser pulses."]],
      ["threat-neutralized", "Surveyor covered", "drill-captains-cover",
        "Keep Sentinel between the Raider and Surveyor. Sentinel needs a clear line for its lasers; leave Surveyor behind and off that line. If you haven't driven off the Raider, keep both orders in place for one more turn and check that Surveyor came through intact.",
        ["Continue both orders for another turn if Raider remains. Keep Surveyor intact."]],
    ], { initialViewRadius: 400 }),
    drill(AI_CAPTAINS_ID, "AI Captains & Adjutant Orders", 120, [2, 3],
      "Enemy ships are probing from the east. Let Adjutant draft a two-ship screen for Vanguard and Skirmisher, brief an AI Captain on Vanguard, and hold the approach.", [
      ["adjutant-drafted", "Staff draft staged", "drill-captains-ai-draft",
        "Now that you have practiced plotting burns, sensors, and reflexes by hand, you do not have to configure every ship manually in a real battle. I can draft courses, sensor sweeps, weapons rules, and captain programs for your whole fleet from plain English. Here is your situation. Hostile ships are probing from the east. Your goal is to hold them off with your two-ship wing: Vanguard covering the eastern approach, Skirmisher guarding the north flank, both ranging east with weapons free, and pulling back if hull damage reaches twenty percent. Click the highlighted headset or press V to tell me your plan live, type it into my dock, or click Draft screen orders to try an example request. I will stage drafts for both ships on the map so you can inspect them. I only draft; you decide whether to adjust or seal them.",
        ["Goal: screen the eastern threat with Vanguard and Skirmisher. Click Live voice (V), type a plan in Adjutant, or click Draft screen orders, then inspect the staged drafts."]],
      ["ai-captain-briefed", "AI watch briefed", "drill-captains-ai-brief",
        "Check both ships on the plot. Their drafts start with basic shield reflexes, which only turn shields toward the first shot. Next, select Vanguard and switch to AI Captain in the Captain drawer. An AI Captain reads your commander's briefing mid-turn on contact, incoming fire, or damage, and adapts Vanguard's course and systems within your limits. Give it a clear job and fallback rule, such as: Screen Skirmisher, range east, keep weapons free, and break west at twenty percent hull damage. End the turn when both ships look right.",
        ["Select Vanguard → Captain drawer → AI Captain. Brief its job, weapons rule, and 20% withdrawal limit, then End Turn."]],
      ["orders-executed", "Watch outcome reviewed", "drill-captains-ai-review",
        "Watch both ships execute your screen and read Vanguard's captain report. Open the Turn Log to see when the captain acted and which orders changed. If live AI captains are offline, the shield reflex still turns Vanguard's shields into the beams while its lasers return fire. Hold the screen for one more turn to finish the drill.",
        ["Review playback and the Turn Log for Vanguard's captain decision, then hold the screen for one more turn."]],
    ], { initialViewRadius: 420 }),
    drill(MISSILE_DEFENSE_ID, "Missile Defence", 60, [2, 3],
      "Range an incoming salvo through jamming and stop its warheads before they reach Bastion.", [
      ["salvo-countered", "Point defence set", "drill-missile-counter",
        "The escort is jamming Bastion from the northeast. Its noise buries weak echoes. Breaker One leads with shields, the second Breaker makes your lasers divide their time, and Mirage Dart hides part of its signature. Aim Bastion's active sensor east and pull the arc down to forty-five degrees. That puts more power on the missiles. Turn on Outpost's active sensor. It can range from outside the jam cone. Keep the lasers free, face Bastion's shields toward the salvo, and end the turn.",
        ["Narrow Bastion’s active sensor east to 60° or less; 45° keeps the jammer out of the beam. Activate Outpost’s off-axis sensor.",
          "Keep lasers weapons free. Face Bastion’s shields toward the salvo. Target sets priority; Payload point-defense can retask the lasers."]],
      ["warheads-engaged", "Warheads engaged", "drill-missile-engage",
        "Use the turn scrubber to compare the first returns and laser pulses. A bearing tells you where to look. A fresh range gives your lasers a firing solution. Breaker One can soak up early shots with its nose shield. Your own pulses don't confirm a hit. If the salvo is closing, keep it in the sensor arc. A burn across its approach makes the missiles turn and can buy another firing cycle before they reach arming range.",
        ["Inspect the ranges and laser pulses in playback. Resume planning and keep the surviving threats in the sensor arc."]],
      ["salvo-defeated", "Salvo defeated", "drill-missile-defeated",
        "Bastion survived. None of the incoming warheads can make another run. In playback, check how long your lasers had between the first ranged fix and the closest approach. That is the time you bought with sensor gain and an off-axis picket. Against another salvo, leave yourself room to turn before the first missile reaches terminal range.",
        ["Bastion survived and the salvo can no longer reach it. Review the first ranged fix and point-defence fire in playback."]],
    ], { initialViewRadius: 1600 }),
    drill(MISSILE_ATTACK_ID, "Missile Attack", 60, [2, 3],
      "Set up a jammer and spotter, then send a shielded and deceptive salvo against Bulwark.", [
      ["ew-and-shield-set", "Jammer, shield & deception set", "drill-missile-ew",
        "A lone missile gives Bulwark's lasers one track to work on. Give them three. Select Static, open electronic warfare, and aim a narrow Jam cone at Bulwark. Leave Static's active sensor on. The whole bubble needs its range. Enable Hammer One's amber shield and face it east to catch the first pulses. Aim Phantom's Conceal cone at Bulwark to hide its emissions. You can also project a signature band from the electronic warfare handle's menu.",
        ["Static: narrow Jam on Bulwark and keep active range. Hammer 1: enable and point the amber shield east.",
          "Phantom: aim Conceal at Bulwark, or project a band from the EW handle’s menu."]],
      ["salvo-launched", "Coordinated strike launched", "drill-missile-launch",
        "Select at least two missile hulls. Right-click Bulwark's ranged contact and choose Strike, or press K and pick the contact. Leave Static on station. With terminal arming, the warheads stay inert until each missile is within arming range of a fresh delivered fix. The default is one hundred kilometres. Static's shared range can qualify each missile, measured from its own hull. Check the strike paths, then end the turn.",
        ["Select at least two warhead hulls, then right-click Bulwark’s ranged contact → Strike · warhead (K).",
          "Terminal arming uses fresh delivered range within 100 km of each missile. Keep Static in the bubble."]],
      ["target-struck", "Bulwark struck", "drill-missile-impact",
        "Play back the run and find the arming receipt before the blast. Static fed the bubble fresh ranges while adding noise to Bulwark's receivers. Hammer One's nose shield could take the first pulses, and Phantom's deceiver made its emissions harder to read. The missiles arrived close enough together to share the risk. The blast took Bulwark out. Its shield was built for laser fire.",
        ["Compare the terminal arming receipt with the blast in playback. The defender’s shield does not stop blast damage."]],
    ], { initialViewRadius: 1400, strikeHorizon: 120 }),
    Object.freeze({ id: PRESET_ID, title: "Ember Watch", predeployed: false, config: SCENARIO_CONFIG,
      milestones: MILESTONES, complete: COMPLETE }),
  ]);
  const getSimulation = id => CURRICULUM.find(simulation => simulation.id === id);
  const isTutorialPreset = id => !!getSimulation(id);
  const nextSimulation = id => isTutorialPreset(id) ? CURRICULUM[CURRICULUM.findIndex(sim => sim.id === id) + 1] : undefined;
  const AUDIO_CLIPS = Object.freeze([...MILESTONES, COMPLETE,
    ...CURRICULUM.filter(sim => sim.predeployed).flatMap(sim =>
      sim.complete === DRILL_COMPLETE ? sim.milestones : [...sim.milestones, sim.complete]), DRILL_COMPLETE]);
  const angleDistance = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  const arcContains = (task, angle) => angleDistance(angle, task.heading) <= task.width / 2;
  const missilePayloads = ["Hammer 1", "Hammer 2", "Phantom"];
  const drillHull = (view, name) => view.own?.find(s => s.name === name && s.alive);
  const drillDraft = (ship, drafts) => drafts?.find(group => group.shipIds.includes(ship.id));
  const strikeFlight = flight => (flight?.legs ?? [flight]).find(leg => leg?.mode === "strike" && leg.arm !== "immediate");
  function missileLaunchCount(view, drafts) {
    const targets = new Map();
    for (const ship of view.own.filter(s => missilePayloads.includes(s.name))) {
      const flight = drafts ? drillDraft(ship, drafts)?.flight : ship.captain?.fleetDirective?.flight ?? ship.flight;
      const target = strikeFlight(flight)?.contactId;
      if (target) targets.set(target, (targets.get(target) ?? 0) + 1);
    }
    return Math.max(0, ...targets.values());
  }
  function missilePreparation(view, drafts, preset = view.preset) {
    function task(name, kind, condition) {
      const ship = drillHull(view, name);
      if (!ship) return false;
      const draft = drillDraft(ship, drafts);
      const pointed = setting => {
        if (setting.mode !== "track") return setting;
        const target = (view.contacts ?? []).find(c => c.ownerId === (ship.contactPictureOwnerId ?? ship.id) &&
          c.id === setting.targetId && c.kind === "track" && !c.stale && !c.mergedInto);
        return { ...setting, heading: target ? Math.atan2(target.y - ship.y, target.x - ship.x) : NaN };
      };
      return ship.inventory.some(m => m.type === kind && m.hp > 0 && condition(pointed(moduleSettings(ship, m, draft))));
    }
    const enabled = setting => setting.enabled !== false && (setting.schedule?.duty ?? 1) > 0;
    const lit = setting => setting.active && setting.mode !== "off" && enabled(setting);
    const aimedEast = setting => arcContains(setting, 0);
    const narrower = setting => setting.width <= Math.PI / 3;
    if (preset === MISSILE_DEFENSE_ID) return {
      bastion: task("Bastion", "sensor", s => lit(s) && narrower(s) && aimedEast(s)),
      outpost: task("Outpost", "sensor", s => lit(s) && arcContains(s, .65)),
      free: task("Bastion", "laser", enabled),
    };
    return {
      jam: task("Static", "deceiver", s => enabled(s) && s.effect === "jam" && narrower(s) && aimedEast(s)),
      range: task("Static", "sensor", s => lit(s) && aimedEast(s)),
      shield: task("Hammer 1", "shield", s => enabled(s) && aimedEast(s)),
      deception: task("Phantom", "deceiver", s => enabled(s) && s.effect === "conceal" && aimedEast(s)),
    };
  }
  const programOf = ship => ship.captain?.fleetDirective?.program ?? ship.captain?.program;
  const contactWatch = program => program?.watch?.wakeWhen?.some(w => w.id === "contact-watch-fire");
  function staffScreenOrders(view, compile) {
    const groups = [{ name: "Vanguard", heading: 0, power: .02 }, { name: "Skirmisher", heading: Math.PI / 2, power: .08 }]
      .map(({ name, heading, power }) => {
        const ship = view.own.find(hull => hull.name === name && hull.alive && hull.editable);
        if (!ship || !["drive", "sensor", "laser", "shield"].every(kind => ship.modules?.[kind] > 0)) return null;
        return { shipIds: [ship.id], flight: { mode: "burn", heading, power, duration: 18 },
          systems: { sensor: { active: true, mode: "fixed", heading: name === "Vanguard" ? 0 : -.3, width: .9 },
            laser: { enabled: true } }, captain: compile({ preset: ["shield-on-fire", "withdraw-on-fire"],
              params: { "withdraw-on-fire": { minHpLoss: ship.inventory.reduce((sum, module) => sum + module.hp, 0) * .2,
                shield: false } } }, ship) };
      });
    return groups.every(Boolean) ? { type: "stage_orders", groups } : null;
  }
  function captainReactionLabel(event) {
    const activity = event.activity, at = event.at ?? event.time;
    if (!activity?.applied?.length || !Number.isFinite(at)) return null;
    const program = activity.id?.replaceAll("-", " ") || (activity.officer === "captain" ? "AI watch" :
      activity.officer === "watch" ? "Watch program" : "Captain program");
    const tasks = String(activity.applied).split(/[,|]\s*/).map(field => field.startsWith("systems:") ? field.slice(8) :
      field.startsWith("module:") || field.startsWith("moduleMissions:") ? "hardware" : field);
    const detail = activity.id ? "" : ` · ${[...new Set(tasks)].slice(0, 2).join(", ")}`;
    return `${program[0].toUpperCase()}${program.slice(1)}${detail} · T+${+at.toFixed(2)} s`;
  }
  function foldTransitEvidence(event) {
    if (event.type !== "translation" || event.side !== "a" || event.truthOnly) return [];
    const earned = [
      event.emergency === false && event.fromLayer === 2 && event.toLayer === 1,
      event.toLayer === 0,
      event.emergency === true,
    ];
    return FOLD_TRANSIT_REFS.filter((_, i) => earned[i]);
  }
  function navRegroupEvidence(simulation, view, own, surviving, separatedFrom) {
    const ownIds = new Set(own.map(ship => ship.id));
    const events = [...(view.turnReport?.notices || []), ...(view.events || [])].filter(event =>
      ownIds.has(event.shipId) && (!event.side || event.side === view.side) && !event.truthOnly &&
      (event.at ?? event.time) <= view.time);
    const parents = new Map(Object.entries(separatedFrom ?? {}));
    for (const event of events)
      if (event.type === "modules-separated" && ownIds.has(event.childId)) parents.set(event.childId, event.shipId);
    const detachmentPair = (source, target) => source !== target && ownIds.has(target) &&
      (parents.has(source) || parents.has(target));
    const merged = events.some(e => e.type === "groups-merged" && detachmentPair(e.shipId, e.targetId));
    const joined = merged || events.some(e => e.type === "local-fleet-joined" && detachmentPair(e.shipId, e.targetId)) ||
      surviving.some(ship => ship.localFleet?.members?.some(({ shipId }) =>
        detachmentPair(ship.id, shipId) && surviving.some(other => other.id === shipId &&
          // A split starts with parent and child coupled; that alone is not a rendezvous.
          (parents.get(shipId) !== ship.id && parents.get(ship.id) !== shipId ||
            ship.friendlyArrival?.shipId === shipId || other.friendlyArrival?.shipId === ship.id))));
    const pathfinder = surviving.find(ship => ship.name === "Pathfinder" && !parents.has(ship.id));
    const burned = ship => {
      const start = !parents.has(ship.id) && NAV_REGROUP_STARTS[ship.name];
      return ship.flight?.mode === "burn" || Math.hypot(ship.vx ?? 0, ship.vy ?? 0) > 0.1 ||
        start && Math.hypot(ship.x - simulation.arena.x - start.x, ship.y - simulation.arena.y - start.y) > 10;
    };
    const resolved = view.turn > 1 && view.turnReport?.endTime > view.turnReport?.startTime;
    const burn = resolved && (pathfinder && live(pathfinder, "drive") ? burned(pathfinder) : surviving.some(burned));
    return { separatedFrom: Object.fromEntries(parents), evidence: [
      burn && "navigation-burn", parents.size > 0 && "modules-separated",
      joined && "local-fleet-joined", merged && "groups-merged",
    ] };
  }
  function drillEvidence(simulation, view, own, labels, uiContext) {
    if (view.side !== "a") return [];
    const holder = name => own.find(ship => ship.name === name && ship.alive !== false);
    const report = view.turnReport, resolved = view.turn > 1 && report?.endTime > report?.startTime;
    const ownIds = new Set(own.map(ship => ship.id));
    const events = [...(report?.notices || []), ...(view.events || [])].filter(event =>
      ownIds.has(event.shipId) && (!event.side || event.side === "a") && !event.truthOnly &&
      (event.at ?? event.time) >= report?.startTime && (event.at ?? event.time) <= view.time);
    const contacts = (view.contacts || []).filter(contact => ownIds.has(contact.ownerId) &&
      contact.layer === 0 && !contact.stale && !contact.friendly && !contact.allied && !contact.authenticatedFriendly &&
      (!contact.side || contact.side !== "a") && ["bearing", "track"].includes(contact.kind) && timeOf(contact) <= view.time);
    const contactBearing = (contact, ship) => ranged(contact) && Number.isFinite(contact.x) && Number.isFinite(contact.y) ?
      Math.atan2(contact.y - ship.y, contact.x - ship.x) : contact.bearing;
    switch (simulation.id) {
      case FOLD_SPACE_ID: {
        const refs = view.foldTransitMilestones ?? events.flatMap(foldTransitEvidence);
        return FOLD_TRANSIT_REFS.map(ref => refs.includes(ref) && ref);
      }
      case "drill-sensors-v1": {
        const fix = contacts.find(ranged);
        const source = rangeSource(fix);
        if (source) labels["ranged-fix"] = {
          "active-cue": "Active echo", "passive-triangulation": "Passive cross-fix", "ranged-contact": "Delivered range",
        }[source];
        return [contacts.some(bearing) ? "bearing-only" : source, source];
      }
      case "drill-flank-cloak-v1": {
        const flanked = resolved && (contacts.some(ranged) || ["Outrider", "Vanguard"].some(name => {
          const ship = holder(name);
          return ship?.layer === 0 && Math.abs(ship.y - simulation.arena.y) >= 320;
        }));
        const fix = resolved &&
          contacts.find(c => ranged(c) && rangeSource(c) === "passive-triangulation" && c.crossFix?.originCount >= 2);
        if (fix) labels["cloak-spotted"] = `Passive cross-fix · ${fix.crossFix.originCount} receivers`;
        return [flanked && "flank-maneuver", fix && "flank-sensor"];
      }
      case "drill-blockade-v1": {
        const ship = holder("Courier");
        const owner = ship?.contactPictureOwnerId ?? ship?.id;
        const settings = ship && live(ship, "deceiver") && ship.systems?.deceiver;
        const concealment = (settings?.groups ?? [settings]).filter(task =>
          task?.effect === "conceal" && task.enabled !== false && (task.schedule?.duty ?? 1) > 0 &&
          (task.signalTargetId === "self" || task.signalTargetId === ship.id));
        const pickets = contacts.filter(c => c.ownerId === owner && ranged(c) && !c.mergedInto && !c.supersededBy);
        const directional = concealment.filter(task => task.width <= blockadeAimLimit);
        const tracked = new Set(directional.filter(task => task.mode === "track" &&
          pickets.some(c => c.id === task.targetId)).map(task => task.targetId));
        const fixed = directional.filter(task => task.mode === "fixed").map(task => ({ task,
          targets: pickets.filter(c => arcContains(task, contactBearing(c, ship))) }));
        const split = fixed.some(({ task, targets }, i) => fixed.some((other, j) =>
          j > i && angleDistance(task.heading, other.task.heading) >= minSplitHeading &&
          targets.some(a => other.targets.some(b => a.id !== b.id))));
        const clear = resolved && ship?.layer === 0 && ship.x >= simulation.rallyLine.x &&
          ship.inventory.every(m => m.hp > 0 && m.hp >= m.maxHp);
        const aimed = resolved && (tracked.size >= 2 || split || clear && concealment.length > 0);
        return [aimed && "directional-concealment", clear && "rally-line"];
      }
      case "drill-shields-weapons-v1": {
        const ship = holder("Aegis"), shield = ship?.systems?.shield;
        const incoming = shield && ship.incomingBeams?.groups?.some(beam => arcContains(shield, beam.bearing));
        const aimed = resolved && ship && live(ship, "shield") && shield?.enabled && (incoming ||
          report.ships?.[ship.id]?.counts?.["combat-shield"] > 0 ||
          contacts.some(c => c.ownerId === (ship.contactPictureOwnerId ?? ship.id) &&
            (shield.mode === "track" ? c.id === shield.targetId : arcContains(shield, contactBearing(c, ship)))));
        const fired = own.some(s => report?.ships?.[s.id]?.counts?.["combat-fire"] > 0) || events.some(e => e.type === "combat-fire");
        const armed = events.some(e => e.type === "warhead-armed" && e.mode === "terminal");
        return [aimed && "shield-bearing", resolved && (fired ? "combat-fire" : armed && "terminal-arming")];
      }
      case "drill-captains-v1": {
        const sentinel = holder("Sentinel"), surveyor = holder("Surveyor");
        const configured = resolved && ["shield-on-fire", "hold-site"].includes(programOf(sentinel ?? {})?.preset) &&
          programOf(surveyor ?? {})?.preset === "evade-and-shield";
        const reacted = resolved && events.find(event => event.type === "captain-decision" && event.shipId === sentinel?.id &&
          event.activity?.applied?.includes("systems:shield"));
        const fired = report?.ships?.[sentinel?.id]?.counts?.["combat-fire"] > 0;
        if (reacted && fired) labels["captain-reacted"] = `Sentinel · ${captainReactionLabel(reacted)}`;
        const victory = view.outcome?.winner === "a";
        const covered = sentinel && surveyor?.inventory.every(m => m.hp > 0 && m.hp >= m.maxHp);
        return [configured && "captain-seal", reacted && fired && "captain-reaction",
          covered && (victory || view.turn >= 3 && (fired || labels["captain-reacted"])) && "screen-held"];
      }
      case AI_CAPTAINS_ID: {
        const vanguard = own.find(ship => ship.name === "Vanguard"), skirmisher = own.find(ship => ship.name === "Skirmisher");
        const wing = [vanguard, skirmisher];
        const draft = ship => uiContext.captainDrafts?.find(g => g.shipIds.includes(ship?.id));
        const duties = row => row?.flight && row.systems?.sensor?.active && row.systems?.laser?.enabled !== false &&
          (row.captain ?? row.program)?.responses?.length;
        const staged = uiContext.staffDraft && wing.every(ship => duties(draft(ship)));
        const executed = resolved && wing.every(ship => duties(ship?.captain?.fleetDirective));
        const watchers = wing.filter(ship => contactWatch(programOf(ship ?? {})) && programOf(ship).briefing?.trim());
        const briefed = watchers.length || wing.some(ship => contactWatch(draft(ship)?.captain ?? programOf(ship ?? {})) && draft(ship)?.briefing?.trim());
        const ids = new Set(watchers.map(ship => ship.id));
        const applied = event => event.type === "captain-decision" && captainReactionLabel(event);
        // Picket may only fire on Vanguard when Skirmisher has the briefed watch.
        const reacted = executed && (events.find(event => ids.has(event.shipId) && applied(event)) ||
          (ids.has(skirmisher?.id) && events.find(event => wing.some(ship => ship?.id === event.shipId && ship.alive) && applied(event))));
        if (reacted && !labels["orders-executed"])
          labels["orders-executed"] = `${own.find(ship => ship.id === reacted.shipId).name} · ${captainReactionLabel(reacted)}`;
        const reviewed = executed && labels["orders-executed"] && (view.turn >= 3 || view.outcome?.winner === "a");
        return [(staged || executed) && "staff-draft", briefed && "watch-briefing", reviewed && "captain-reaction"];
      }
      case MISSILE_DEFENSE_ID: {
        const bastion = holder("Bastion"), outpost = holder("Outpost");
        const prep = missilePreparation(view, uiContext.captainDrafts, simulation.id);
        const countered = prep.bastion && prep.outpost && prep.free;
        const shots = [bastion, outpost].some(ship => report?.ships?.[ship?.id]?.counts?.["combat-fire"] > 0);
        const echo = contacts.some(c => c.kind === "track" && rangeSource(c) === "active-cue" && timeOf(c) > report?.startTime);
        const engaged = resolved && bastion && shots && echo;
        if (engaged) labels["warheads-engaged"] = "Active ranging · point defence fired";
        const victory = bastion && view.outcome?.reason === "drill-salvo-defeated" && view.outcome.winner === "a";
        return [countered && "defence-ready", engaged && "point-defence", victory && "all-warheads-neutralized"];
      }
      case MISSILE_ATTACK_ID: {
        const prep = missilePreparation(view, uiContext.captainDrafts);
        const launched = resolved && missileLaunchCount(view) >= 2;
        const payloadIds = new Set(own.filter(s => missilePayloads.includes(s.name)).map(s => s.id));
        const blasts = events.filter(e => payloadIds.has(e.shipId) && e.type === "combat-blast");
        const armed = [...events, ...(view.events || [])].find(e => e.side === "a" && !e.truthOnly &&
          e.type === "warhead-armed" && e.mode === "terminal" &&
          blasts.some(blast => blast.shipId === e.shipId && (e.at ?? e.time) <= (blast.at ?? blast.time)));
        const victory = armed && view.outcome?.winner === "a" && view.outcome.reason === "drill-fleet-destroyed";
        if (victory) labels["target-struck"] = `Terminal armed · ${own.find(s => s.id === armed.shipId).name}`;
        return [Object.values(prep).every(Boolean) && "strike-prepared", launched && "terminal-strike-sealed",
          victory && "terminal-impact"];
      }
      default: return [];
    }
  }
  function evaluateDrill(simulation, view, priorState, uiContext) {
    const evidenceLabels = { ...priorState.evidenceLabels };
    const own = (view.own || []).filter(ship => ship.side === "a");
    const surviving = own.filter(ship => ship.alive !== false);
    const nav = view.side === "a" && simulation.id === NAV_REGROUP_ID &&
      navRegroupEvidence(simulation, view, own, surviving, priorState.separatedFrom);
    const evidence = nav ? nav.evidence : drillEvidence(simulation, view, own, evidenceLabels, uiContext);
    const steps = simulation.milestones;
    const observedIds = steps.filter(({ id }, index) => evidence[index] || priorState.observedIds?.includes(id)).map(s => s.id);
    const skippedIds = steps.map(s => s.id).filter(id => !observedIds.includes(id) && priorState.skippedIds?.includes(id));
    const pending = id => !observedIds.includes(id) && !skippedIds.includes(id);
    const current = steps.findIndex(s => pending(s.id));
    const activeStepId = steps[current]?.id ?? null;
    let blockerCode = null;
    if (activeStepId && view.side === "a") {
      if (view.own && !surviving.length) blockerCode = "DRILL_HULL_LOST";
      else if (nav && pending("burn-plotted") && !surviving.some(ship => live(ship, "drive")))
        blockerCode = "DRILL_DRIVES_LOST";
      else if (nav && ["hull-separated", "fleet-rendezvous", "hulls-docked"].some(pending) &&
          surviving.every(ship => Array.isArray(ship.inventory)) &&
          surviving.reduce((count, ship) => count + ship.inventory.filter(m => m.alive !== false && m.hp > 0).length, 0) < 2)
        blockerCode = "DRILL_MODULES_LOST";
    }
    return { observedIds, skippedIds, provisionalIds: [], activeStepId, blockerCode,
      evidenceRef: (current < 0 ? evidence.findLast(Boolean) : evidence[current]) || null, evidenceLabels,
      ...(nav && { separatedFrom: nav.separatedFrom }),
      conditions: Object.fromEntries(steps.map(({ id, chips }) =>
        [id, chips.map(label => ({ label, met: observedIds.includes(id) }))])) };
  }
  function evaluateMilestones({ view = {}, uiContext = {}, priorState = {}, presetId = view.preset ?? PRESET_ID } = {}) {
    const simulation = getSimulation(presetId);
    if (simulation?.predeployed) return evaluateDrill(simulation, view, priorState, uiContext);
    if (view.side && view.side !== "a") view = {};
    const deployed = !!view.phase && view.phase !== "deployment";
    const own = (view.own || []).filter(ship => !ship.side || ship.side === "a");
    const surviving = own.filter(ship => ship.alive !== false);
    const capture = surviving.some(s => live(s, "capture") && live(s, "drive"));
    const fitted = deployed ? capture : (uiContext.plan ?? view.plan)?.ships?.some(s => live(s, "capture") && live(s, "drive"));
    const ownIds = new Set(own.map(s => s.id));
    const events = [...(view.events || []), ...(view.turnReport?.notices || [])].filter(e =>
      (!e.side || e.side === "a") && ownIds.has(e.shipId));
    const inward = deployed && (own.some(s => Number.isInteger(s.layer) && s.layer < 2) ||
      events.some(e => ["translation", "gateway-transit"].includes(e.type) && e.toLayer < e.fromLayer));
    const forecast = deployed && !view.submitted && (uiContext.draftForecast?.paths || []).some(path =>
      ownIds.has(path.id) && path.points?.some((point, i, points) => i > 0 && point.layer < points[i - 1].layer));
    const program = s => s.captain?.fleetDirective?.program ?? s.captain?.program;
    const hasPreset = p => !!p?.preset?.length ||
      p?.orders === "Execute assigned flight and system orders; retain them unless an authorized contingency applies.";
    const hasDirective = p => typeof p?.briefing === "string" && !!p.briefing.trim();
    const presets = !!surviving.length && surviving.every(s => hasPreset(program(s)));
    const directives = !!surviving.length && surviving.every(s => hasDirective(program(s)));
    const planned = surviving.map(s => {
      const draft = uiContext.captainDrafts?.find(g => g.shipIds.includes(s.id));
      const base = draft?.captain ?? program(s);
      return draft?.briefing ? { ...base, briefing: draft.briefing } : base;
    });
    const sealed = deployed && ((view.turn >= 1 && view.submitted) || view.turn > 1 || !!view.turnReport);
    const contacts = [...(view.contacts || []), ...(view.contactHistory || [])].filter(c =>
      !c.friendly && !c.allied && !c.authenticatedFriendly && c.side !== "a");
    const firstRange = contacts.filter(ranged).reduce((first, contact) => {
      if (!first) return contact;
      const currentAt = timeOf(contact) ?? Infinity, firstAt = timeOf(first) ?? Infinity;
      return currentAt < firstAt || currentAt === firstAt &&
        rangeSource(first) === "ranged-contact" && rangeSource(contact) !== "ranged-contact" ? contact : first;
    }, null);
    const firstAt = timeOf(firstRange || {});
    const sawBearing = contacts.some(bearing);
    const previousRange = priorState.observedIds?.includes("fix-contact");
    const bearingFirst = priorState.contactEvidence?.bearingFirst === true || !previousRange &&
      (!!priorState.contactEvidence?.bearingSeen || sawBearing && (!firstRange || contacts.some(c =>
        bearing(c) && Number.isFinite(firstAt) && timeOf(c) < firstAt)));
    const source = priorState.contactEvidence?.rangeSource && priorState.contactEvidence.rangeSource !== "ranged-contact" ?
      priorState.contactEvidence.rangeSource : rangeSource(firstRange) ?? priorState.contactEvidence?.rangeSource ?? null;
    const ownJam = surviving.some(s => {
      if (!live(s, "deceiver")) return false;
      const tasks = [s.systems?.deceiver, ...Object.values(s.moduleMissions || {}), ...(s.systems?.deceiver?.groups || [])];
      return tasks.some(t => t?.effect === "jam" && t.enabled !== false &&
        contacts.some(c => c.id && (c.id === t.targetId || c.id === t.signalTargetId)));
    });
    const engagement = events.some(e => e.type === "captain-decision" &&
      !["continued", "continue", "held", "fallback", "unresolved", "partial"].includes(e.status ?? e.activity?.status)) ? "captain-reaction" :
      events.some(e => e.type === "combat-fire") || own.some(s => view.turnReport?.ships?.[s.id]?.counts?.["combat-fire"] > 0) ? "combat-fire" :
        events.some(e => e.type === "warhead-armed" && e.mode === "terminal") ? "terminal-arming" : ownJam ? "active-jam" : null;
    const extracted = (view.objectives?.score?.a ?? 0) >= 1;
    const cargo = surviving.some(s => live(s, "capture") && (s.carryingRelic || s.cargoCount > 0 ||
      view.relic?.ownCargo?.some(row => row.shipId === s.id)));
    const survey = cargo || extracted || !!view.publicRelicSites?.length || !!view.relic?.anchored?.fixes?.length ||
      view.relic?.fix?.kind === "body" || Object.values(view.relic?.localSites || {}).some(s => s.fix || s.qualified) ||
      !!priorState.conditions?.["survey-extract"]?.[0]?.met;
    const conditions = [
      [!!fitted, deployed], [forecast || inward, inward], [
        !!planned.length && planned.every(hasPreset),
        !!planned.length && planned.every(hasDirective), sealed && presets && directives],
      [bearingFirst || sawBearing || !!source, !!source], [!!engagement],
      [survey, cargo || extracted || !!priorState.conditions?.["survey-extract"]?.[1]?.met, extracted],
    ];
    const achieved = [deployed && capture, inward, presets && directives && sealed, !!source, !!engagement, extracted];
    const observedIds = STEP_IDS.filter((id, i) => achieved[i] || priorState.observedIds?.includes(id));
    const skippedIds = STEP_IDS.filter(id => !observedIds.includes(id) && priorState.skippedIds?.includes(id));
    const activeStepId = STEP_IDS.find(id => !observedIds.includes(id) && !skippedIds.includes(id)) ?? null;
    const provisionalIds = !observedIds.includes("chart-transit") && !skippedIds.includes("chart-transit") && forecast ? ["chart-transit"] : [];
    const blockerCode = deployed && !extracted && !view.outcome?.score?.a && !surviving.some(s => live(s, "capture")) ?
      "NO_CAPTURE_HULL" : view.phase === "deployment" && !fitted ? "MISSING_CAPTURE_MODULE" : null;
    const refs = [achieved[0] && "deployment", inward ? "gateway-transit" : forecast && "gateway-forecast",
      achieved[2] && "captain-seal", source || sawBearing && "bearing-only", engagement,
      extracted ? "extraction" : cargo ? "cargo-aboard" : survey && "site-survey"];
    return { observedIds, skippedIds, provisionalIds, activeStepId, blockerCode,
      evidenceRef: (activeStepId ? refs[STEP_IDS.indexOf(activeStepId)] : refs.findLast(Boolean)) || null,
      contactEvidence: { bearingSeen: sawBearing || !!priorState.contactEvidence?.bearingSeen, bearingFirst, rangeSource: source },
      conditions: Object.fromEntries(MILESTONES.map((step, i) => [step.id,
        step.chips.map((label, j) => ({ label, met: observedIds.includes(step.id) || conditions[i][j] }))])),
    };
  }
  const api = { PRESET_ID, NAV_REGROUP_ID, NAV_REGROUP_STARTS, FOLD_SPACE_ID, FOLD_TRANSIT_REFS, foldTransitEvidence, AI_CAPTAINS_ID, MISSILE_DEFENSE_ID, MISSILE_ATTACK_ID, STAFF_ORDER_REQUEST, staffScreenOrders, VERSION, FLEET_NAME, SCENARIO_CONFIG, SUGGESTED_FLEET, MILESTONES, COMPLETE, STEP_IDS,
    missilePreparation, missileLaunchCount, combatThreatDrill,
    BLOCKER_CODES, EVIDENCE_REFS, CURRICULUM, AUDIO_CLIPS, maxCloakArcDegrees, captainReactionLabel,
    getSimulation, isTutorialPreset, nextSimulation, evaluateMilestones };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else globalThis.TutorialScenario = api;
})();
