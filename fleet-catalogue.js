(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CbeamsFleetCatalogue = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  "use strict";
  const clone = value => {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(clone);
    const out = {};
    for (const k of Object.keys(value)) if (value[k] !== undefined) out[k] = clone(value[k]);
    return out;
  };
  const freeze = value => {
    if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
    return value;
  };
  const ship = (name, count, modules) => ({ name, count, modules });
  const doctrine = (id, name, totalCost, role, ships, purpose, tradeoff) => ({
    id, name, totalCost, role, ships, purpose,
    strengths: [role], tradeoffs: [tradeoff],
    confidence: "Hypothetical hand design; exact cost, deployment and acceleration checked, not combat effectiveness.",
    credits: ["Hand-designed catalogue"],
  });
  // Shared light and specialist hardware. Every module has unit mass, so a
  // lone payload with two drives is a light craft (~0.73 km/s²) and ordinary
  // armed or cargo hulls sit near 0.64-0.68 km/s².
  const PROBE = { drive: 2, sensor: 1 }, DECOY = { drive: 2, deceiver: 1 }, DART = { drive: 2, warhead: 1 };
  const PICKET = { drive: 3, sensor: 1, laser: 1 }, BREACH = { drive: 3, sensor: 1, warhead: 1 };
  const LOOKOUT = { drive: 3, sensor: 2 }, COURIER = { drive: 3, sensor: 1, capture: 1 };
  const CARRIER = { drive: 5, sensor: 1, capture: 1, shield: 1 }, MIRROR = { drive: 5, sensor: 1, deceiver: 2 };
  const ESCORT = { drive: 6, sensor: 1, laser: 2, shield: 1 }, HEAVY_ESCORT = { drive: 9, sensor: 2, laser: 3, shield: 1 };
  // Shared across profiles; public-site statements name that rule set explicitly.
  const examples = freeze([
    { id: "trident-assault", name: "Trident Assault", totalCost: 125, role: "Three armed extractors for concentrated site pressure, with a light screen.",
      ships: [
        { name: "Trident Lead", count: 1, modules: { drive: 12, sensor: 2, capture: 1, shield: 1, laser: 4 } },
        { name: "Trident Wing", count: 2, modules: { drive: 12, sensor: 2, capture: 1, shield: 1, laser: 4 } },
        ship("Laser Picket", 1, PICKET), ship("Probe", 2, PROBE), ship("Decoy", 1, DECOY), ship("Dart", 2, DART),
      ],
      purpose: "Take and hold objectives with three armed extractors that can dig, contest an unfinished dig as eligible active extractors, score and fight. Probes, a picket, a decoy and darts screen the approach.",
      strengths: ["Four lasers co-tasked as the hull's original array fire one combined pulse. In ideal source arithmetic that out-paces a facing default shield's recharge; one or two lasers do not.",
        "Three capture hulls keep a two-relic plan plus one spare. Two can concentrate on one site while the third works another."],
      tradeoffs: ["Tridents sit in the normal 0.66 km/s² band: objective pressure, not a stern chase.",
        "Concentrating cedes a site; splitting risks defeat in detail. One directional shield is not all-round protection, and a raised own shield covering the firing bearing withholds your own shots."],
      counterplay: ["Win another site's timing race while the Tridents concentrate, and leave early on a different realspace route.",
        "Use body occlusion, off-arc bearings or local numbers rather than accept their preferred firing geometry."],
      confidence: "Hypothetical; exact cost, hardware and launch acceleration checked. No engagement, win-rate or enjoyment result.",
      credits: ["Astra proposal", "Opus 5.5 independent review"] },
    { id: "cutlass-pair", name: "Cutlass Pair", totalCost: 125, role: "Two battle extractors with a dedicated six-laser cutter and pickets.",
      ships: [
        { name: "Cutter", count: 1, modules: { drive: 13, sensor: 2, laser: 6, shield: 1 } },
        { name: "Battle Extractor", count: 2, modules: { drive: 11, sensor: 2, capture: 1, shield: 1, laser: 3 } },
        ship("Laser Picket", 2, PICKET), ship("Probe", 1, PROBE), ship("Decoy", 1, DECOY), ship("Dart", 2, DART),
      ],
      purpose: "Escort and interdiction: two armed extractors and a six-laser Cutter that reinforces a site fight or waits ahead of a delivered escape route. Pickets and a probe extend the watch.",
      strengths: ["Six concentrated lasers are a materially different investment from a token support gun.",
        "Each extractor keeps three guns, two sensors and a shield instead of becoming an unarmed lure."],
      tradeoffs: ["The Cutter cannot score or contest a dig by presence. At about 0.65 km/s² it has no speed edge over the extractors: ideal rest-to-rest is about 555 s for 50,000 km and 784 s for 100,000 km including braking to rest, before turning, gravity, obstacles, acquisition and decision delay.",
        "Only two capture modules and no spare: losing either extractor ends parallel two-carrier scoring."],
      counterplay: ["Make the Cutter choose between two threatened extractors, or score at a site it cannot reach in time.",
        "Leave early on another trajectory, or use occlusion and shield geometry to deny firing dwell."],
      confidence: "Hypothetical; exact cost and hardware checked. Reach figures are ideal kinematics, not an interception guarantee.",
      credits: ["Astra proposal", "Opus 5.5 independent review"] },
    { id: "site-squatters", name: "Site Squatters", totalCost: 125, role: "Four armed capture hulls for distributed site contests.",
      ships: [
        { name: "Squatter", count: 3, modules: { drive: 8, sensor: 1, capture: 1, shield: 1, laser: 2 } },
        { name: "Rover", count: 1, modules: { drive: 8, sensor: 1, capture: 1, shield: 1, laser: 2 } },
        ship("Laser Picket", 2, PICKET), ship("Probe", 3, PROBE), ship("Dart", 3, DART), ship("Decoy", 1, DECOY),
      ],
      purpose: "Contest and multi-angle pressure: four armed capture hulls can attend every site and still keep a rover. Pickets, probes and darts add off-axis watchers and threats.",
      strengths: ["An eligible active extractor at a site halts the opponent's unfinished excavation there, forcing a fight, a stall or a different site.",
        "Converging from separate bearings can reach outside a shield's arc; four capture paths survive losses."],
      tradeoffs: ["Two lasers on one bearing cannot out-pace a facing default shield's recharge in ideal arithmetic; each hull needs off-arc help.",
        "Contest is not progress: your own unfinished dig there stops too, the hold ends if you leave or lose eligibility, and completed excavation still couples. One sensor per squatter."],
      counterplay: ["Concentrate on one squatter before others converge, or finish a dig where none is present.",
        "Defeat or displace the squatter, then resume the halted excavation."],
      confidence: "Hypothetical; exact cost and hardware checked. Contest value untested.",
      credits: ["Opus 5.5 proposal", "Astra independent review"] },
    { id: "breach-convoy", name: "Breach Convoy", totalCost: 125, role: "Two extractors with explosive breach darts and a gun screen.",
      ships: [
        { name: "Breach Extractor", count: 2, modules: { drive: 11, sensor: 2, capture: 1, shield: 1, laser: 3 } },
        ship("Breach Dart", 5, BREACH),
        { name: "Gun Screen", count: 1, modules: { drive: 6, sensor: 1, laser: 3 } },
        ship("Laser Picket", 1, PICKET), ship("Probe", 2, PROBE), ship("Decoy", 1, DECOY),
      ],
      purpose: "Armed extractors and a gun screen with five expendable warhead hulls that threaten a defender holding a site.",
      strengths: ["Warhead blast is not stopped by shields, posing a different defensive problem from more co-pointed guns.",
        "Ten lasers keep a conventional fight available if no warhead approach is."],
      tradeoffs: ["Blast requires actual close geometry, destroys the whole Dart and can destroy nearby allies. A public site is not a target lock or homing order.",
        "Darts and screen are unshielded; only two capture modules. Warhead modules award no destruction points, but each Dart puts 5 support points at risk: losing its 3 drives and sensor awards the opponent 5. Your own non-warhead modules destroyed in its blast also score for them."],
      counterplay: ["Destroy or evade Darts before proximity: that prevents the blast, and destroying a Dart's drives and sensor scores 5. Keep valuable hulls apart.",
        "Exploit the unshielded screen, or race another site while the breach assembles."],
      confidence: "Hypothetical; exact cost and hardware checked. Warhead delivery untested.",
      credits: ["Astra proposal", "Opus 5.5 independent review"] },
    { id: "armed-pathfinders", name: "Armed Pathfinders", totalCost: 125, role: "Four lightly armed survey-and-capture paths with a probe and decoy screen.",
      ships: [
        { name: "Pathfinder Lead", count: 1, modules: { drive: 8, sensor: 2, capture: 1, shield: 1, laser: 1 } },
        { name: "Pathfinder East", count: 1, modules: { drive: 7, sensor: 2, capture: 1, shield: 1, laser: 1 } },
        { name: "Pathfinder West", count: 1, modules: { drive: 7, sensor: 2, capture: 1, shield: 1, laser: 1 } },
        { name: "Pathfinder Far", count: 1, modules: { drive: 7, sensor: 2, capture: 1, shield: 1, laser: 1 } },
        ship("Laser Picket", 2, PICKET), ship("Probe", 4, PROBE), ship("Decoy", 4, DECOY),
      ],
      purpose: "Four armed capture hulls built for hidden-site search, with probes and decoys to widen and blur the search; the editable 125-point default.",
      strengths: ["Four capture paths and fourteen sensors; pathfinders about 0.64-0.68 km/s², probes and decoys 0.73.",
        "Several hulls together can attack from different bearings."],
      tradeoffs: ["One laser cannot out-pace a facing default shield's recharge in ideal arithmetic: a lone pathfinder is a weak site fighter.",
        "Wide splits can leave every hull outmatched by concentrated force."],
      counterplay: ["Concentrate guns on one pathfinder and face your shield toward it.",
        "Contest a site it works with a stronger armed extractor."],
      confidence: "Hypothetical; exact cost and hardware checked. Retained as a control, not a public-site recommendation.",
      credits: ["Astra proposal", "Opus 5.5 independent review"] },
    doctrine("spearhead-75", "Spearhead", 75, "Two carriers behind an approach-denial vanguard and a light screen.", [
      ship("Runner", 2, CARRIER),
      ship("Vanguard", 1, { drive: 9, sensor: 1, laser: 4, shield: 1 }),
      ship("Laser Picket", 1, PICKET), ship("Probe", 2, PROBE), ship("Decoy", 1, DECOY), ship("Dart", 2, DART),
    ], "Send the armed vanguard ahead of two runners to threaten the enemy approach; runners dig and leave on separate routes while probes and a picket watch the flanks.",
    "Only two cargo slots. Denial requires delivered contacts, sight lines and firing dwell; the vanguard cannot capture."),
    doctrine("jackals-75", "Jackals", 75, "Armed capture hunters spoil digs or steal loose cargo.", [
      ship("Hunter", 2, { drive: 7, sensor: 1, capture: 1, laser: 3 }),
      ship("Laser Picket", 1, PICKET), ship("Probe", 3, PROBE), ship("Dart", 3, DART), ship("Decoy", 1, DECOY),
    ], "Hunt delivered extractor contacts with capture-capable gunships, then recover dropped cargo by its delivered cargo ID. Probes supply evidence; darts add a close explosive threat.",
    "Unshielded hunters must earn a pickup geometry, not merely destroy a carrier. Warhead blast can destroy cargo and allies."),
    doctrine("whisper-75", "Whisper Flotilla", 75, "Sensorless missile carriers with couriers and probes.", [
      ship("Missile Carrier", 2, { drive: 10, warhead: 6, deceiver: 1 }),
      ship("Courier", 2, COURIER), ship("Probe", 3, PROBE), ship("Decoy", 2, DECOY), ship("Dart", 1, DART),
    ], "Keep missile hulls free of sensors and beam emitters; use the probes' delivered evidence. Explicitly separate paid drive/warhead darts before sacrificing them; the couriers can still score.",
    "Not invisible: thrust, deception and cold hull returns remain detectable. Concealment needs deliberate tasking; couriers are unshielded."),
    doctrine("bulwark-75", "Bulwark Pair", 75, "Shielded three-laser extractors with a picket screen.", [
      ship("Brawler", 2, { drive: 10, sensor: 1, capture: 1, shield: 1, laser: 3 }),
      ship("Laser Picket", 1, PICKET), ship("Probe", 2, PROBE), ship("Decoy", 1, DECOY), ship("Dart", 1, DART),
    ], "Bring two shielded gun arrays to a site, then choose between concentrated fire and two independent digs. The picket and probes watch other bearings.",
    "Directional shields can withhold your own shots. Three lasers are not a guaranteed shield breach; concentrating leaves another site open."),
    doctrine("mirage-75", "Mirage Runners", 75, "Two shielded runners and three capture-capable deceiver hulls.", [
      ship("Runner", 2, CARRIER),
      ship("Veiled Digger", 3, { drive: 3, capture: 1, deceiver: 1 }),
      ship("Decoy", 3, DECOY), ship("Probe", 2, PROBE), ship("Lookout", 1, LOOKOUT),
    ], "Split capture routes between shielded runners and veiled diggers. Aim hull deception toward likely observers; keep spare capture hulls for recovery.",
    "No weapons. Capture operations and cargo remain bright despite hull deception; extra capture modules add capacity, not excavation speed."),
    doctrine("terns-75", "Tern Flight", 75, "Three lean carriers with three light gun escorts.", [
      ship("Tern", 3, COURIER),
      ship("Escort", 3, PICKET), ship("Probe", 3, PROBE), ship("Decoy", 3, DECOY), ship("Dart", 1, DART),
    ], "Assign three independent capture routes and retain a spare scoring path. Light escorts watch approaches or accompany the most exposed carrier.",
    "No shields and only token escort guns. Evade concentrated brawlers; three carriers do not accelerate excavation at one site."),
    doctrine("spearhead-125", "Lance and Runners", 125, "Two carriers covered by a seven-laser vanguard and pickets.", [
      ship("Runner", 2, CARRIER),
      ship("Lance", 1, { drive: 16, sensor: 2, laser: 7, shield: 1 }),
      ship("Laser Picket", 3, PICKET), ship("Probe", 4, PROBE), ship("Decoy", 3, DECOY), ship("Dart", 2, DART),
    ], "Use the Lance to threaten a delivered approach before the runners arrive, then protect one extraction corridor while the other runner takes a different route.",
    "One vanguard cannot cover both routes. Runners and light craft are not an interception guarantee."),
    doctrine("jackals-125", "Corsair Pack", 125, "Two shielded cargo hunters with a scout, pickets and a breach dart.", [
      ship("Corsair", 2, { drive: 14, sensor: 2, capture: 1, laser: 5, shield: 1 }),
      ship("Scout", 1, { drive: 5, sensor: 3 }), ship("Breach Dart", 1, BREACH),
      ship("Laser Picket", 2, PICKET), ship("Probe", 2, PROBE), ship("Decoy", 2, DECOY),
    ], "Scout for delivered extraction activity, pressure its defenders with the Corsairs, and capture at the site or recover delivered loose cargo after a fight.",
    "Only two capture slots. A suicidal dart risks its paid drives and sensor; blast and shield-facing mistakes can defeat the recovery plan."),
    doctrine("whisper-125", "Silent Knives", 125, "Three low-emitter missile carriers and two scoring couriers.", [
      ship("Knife Carrier", 3, { drive: 13, warhead: 8, deceiver: 1 }),
      ship("Courier", 2, COURIER), ship("Spotter", 1, LOOKOUT),
      ship("Decoy", 3, DECOY), ship("Probe", 3, PROBE), ship("Dart", 3, DART),
    ], "Leave active search to the spotter, probes and couriers; missile carriers carry no sensors, lasers or shields. Explicit drive/warhead separations can threaten a held site while couriers extract elsewhere.",
    "Minimal emitters are not invisibility. Darts still need physical guidance from delivered evidence, and nearby friendly hulls are vulnerable to blast."),
    doctrine("mirage-125", "Veiled Harvest", 125, "Two shielded harvesters, three deceiver diggers and a gun escort.", [
      ship("Harvester", 2, CARRIER),
      ship("Veiled Digger", 3, { drive: 5, capture: 1, deceiver: 2 }),
      ship("Escort", 1, { drive: 8, sensor: 2, laser: 3 }),
      ship("Decoy", 4, DECOY), ship("Probe", 3, PROBE), ship("Laser Picket", 2, PICKET),
    ], "Use hull deception on the diggers' approaches and retain alternate capture routes. Send the escort to the harvester or digger facing a delivered threat.",
    "Capture and cargo radiation remain visible. Five capture hulls share one substantial gun array."),
    doctrine("terns-125", "Threefold Rush", 125, "Three shielded carriers with twin-laser escorts and a picket screen.", [
      ship("Carrier", 3, CARRIER),
      ship("Escort", 2, { drive: 5, sensor: 1, laser: 2 }),
      ship("Laser Picket", 3, PICKET), ship("Probe", 4, PROBE), ship("Decoy", 4, DECOY), ship("Lookout", 1, LOOKOUT),
    ], "Reach three sites independently or keep a reserve carrier; send escorts and pickets where delivered evidence shows the greatest exposure.",
    "Escort pairs are not a heavy battle line. Splitting widely can leave each carrier isolated through the long excavation dwell."),
    doctrine("spearhead-200", "Spearhead Screen", 200, "Two carriers, a heavy denial vanguard, escorts and a scout.", [
      ship("Runner", 2, { drive: 6, sensor: 2, capture: 1, shield: 1 }),
      ship("Vanguard", 1, { drive: 22, sensor: 3, laser: 10, shield: 2 }),
      ship("Forward Scout", 1, LOOKOUT), ship("Escort", 3, ESCORT),
      ship("Laser Picket", 2, PICKET), ship("Probe", 4, PROBE), ship("Decoy", 3, DECOY), ship("Dart", 3, DART),
    ], "Use a separate scout to cue the heavy vanguard while the runners split their capture routes. Reinforce the threatened approach instead of asking the carriers to chase.",
    "Two shields add banks, not automatic all-round coverage. Most weapons are in one hull, and only the runners can score."),
    doctrine("jackals-200", "Reaver Wing", 200, "Three armed capture hunters supported by a heavy cutter.", [
      ship("Reaver", 3, { drive: 14, sensor: 2, capture: 1, laser: 5, shield: 1 }),
      ship("Cutter", 1, { drive: 13, sensor: 2, laser: 6, shield: 1 }),
      ship("Laser Picket", 2, PICKET), ship("Probe", 4, PROBE), ship("Decoy", 2, DECOY),
      ship("Breach Dart", 1, BREACH), ship("Dart", 1, DART),
    ], "Threaten enemy extractors on multiple delivered routes; bring the cutter to the real fight. Every Reaver can take over a site or recover a delivered cargo stream.",
    "Little expendable breach hardware. Capturing cargo needs actual proximity and time, and an unfound escaping carrier cannot be targeted by its hidden identity."),
    doctrine("whisper-200", "Night Convoy", 200, "Three sensorless missile carriers cover three shielded couriers.", [
      ship("Night Carrier", 3, { drive: 19, warhead: 12, deceiver: 1 }),
      ship("Courier", 3, CARRIER), ship("Passive Picket", 1, LOOKOUT),
      ship("Laser Picket", 2, PICKET), ship("Decoy", 5, DECOY), ship("Probe", 4, PROBE), ship("Dart", 2, DART),
    ], "Use a picket as a passive lookout after deployment; keep missile hulls sensorless and split real paid darts deliberately. Couriers provide a parallel extraction plan.",
    "Thrust and deception still emit. Passive sensing may lack range, and arming an unsplit carrier sacrifices its entire hull in the blast."),
    doctrine("bulwark-200", "Shieldwall", 200, "Three shielded laser extractors with a scout and picket screen.", [
      ship("Heavy Brawler", 2, { drive: 18, sensor: 2, capture: 1, shield: 2, laser: 7 }),
      ship("Flank Brawler", 1, { drive: 15, sensor: 2, capture: 1, shield: 1, laser: 6 }),
      ship("Scout", 1, LOOKOUT),
      ship("Laser Picket", 2, PICKET), ship("Probe", 4, PROBE), ship("Decoy", 4, DECOY), ship("Dart", 1, DART),
    ], "Concentrate two heavy arrays on a contested approach and use the flank brawler on another bearing or another dig. All three battle hulls retain a scoring path.",
    "Each shield bank is paid hardware and mass. Raised own shields can block shots, and a distant race can finish before the battle line arrives."),
    doctrine("mirage-200", "Hall of Mirrors", 200, "Three shielded harvesters, three deceiver diggers and mirrors.", [
      ship("Harvester", 3, CARRIER),
      ship("Veiled Digger", 3, { drive: 5, capture: 1, deceiver: 2 }),
      ship("Gun Escort", 1, { drive: 9, sensor: 2, laser: 4 }),
      ship("Mirror", 4, MIRROR), ship("Probe", 3, PROBE), ship("Laser Picket", 3, PICKET),
      ship("Escort", 1, ESCORT), ship("Lookout", 1, LOOKOUT),
    ], "Distribute capture hulls across public sites and aim the mirrors' hull deception toward likely observers. Keep the gun escort near the most threatened extraction.",
    "Nineteen hulls require separated approaches. Deception cannot mask capture or cargo radiation, and one gun escort cannot defend every hull."),
    doctrine("terns-200", "Swift Convoy", 200, "Three carriers with four shielded escorts and a light screen.", [
      ship("Carrier", 3, { drive: 6, sensor: 2, capture: 1, shield: 1 }),
      ship("Escort", 4, HEAVY_ESCORT),
      ship("Laser Picket", 3, PICKET), ship("Probe", 4, PROBE), ship("Decoy", 4, DECOY), ship("Dart", 1, DART),
    ], "Keep three independent capture routes and escort the carriers whose delivered threats justify it. Reserve the third carrier for a late opening or a lost cargo slot.",
    "Four escorts cannot shadow every carrier and picket. Multiple carriers at one site add capacity, not excavation speed; avoid a prolonged concentrated gunfight."),
    doctrine("picket-300", "Farwatch Relay", 300, "Sensor pickets cue three strike hulls and dual-slot carriers.", [
      ship("Cargo Tender", 3, { drive: 9, sensor: 2, capture: 2, shield: 2 }),
      ship("Farwatch", 5, { drive: 6, sensor: 4 }),
      ship("Strike Cutter", 3, { drive: 13, sensor: 2, laser: 6, shield: 1 }),
      ship("Laser Picket", 3, PICKET), ship("Decoy", 4, DECOY), ship("Probe", 1, PROBE), ship("Breach Dart", 1, BREACH),
    ], "Place farwatch pickets on separate bearings to develop delivered evidence, then move cutters toward a chosen threat. Dual-slot tenders can collect two relics sequentially or recover a loose cargo without unloading.",
    "More sensors are paid hardware, not global vision or a relay-delay exemption. Extra capture modules add cargo capacity, never dig speed; farwatch hulls are unarmed."),
    doctrine("mirage-300", "Ghost Procession", 300, "Dual-slot carriers, deceiver diggers, mirrors and missile hulls.", [
      ship("Harvester", 3, { drive: 6, sensor: 1, capture: 2, shield: 1 }),
      ship("Veiled Digger", 4, { drive: 6, capture: 1, deceiver: 3 }),
      ship("Missile Carrier", 3, { drive: 19, warhead: 12, deceiver: 1 }),
      ship("Spotter", 1, { drive: 5, sensor: 3 }),
      ship("Mirror", 4, MIRROR), ship("Probe", 4, PROBE), ship("Decoy", 4, DECOY), ship("Dart", 2, DART),
    ], "Use hull deception on the diggers and sensorless missile carriers while dual-slot harvesters collect cargo. Separate paid darts before risking a carrier's blast.",
    "Twenty-five hulls and no lasers. Capture and cargo remain bright, thrust is observable and blast endangers the many friendly capture hulls."),
    doctrine("spearhead-300", "Lance Armada", 300, "Three carriers with two heavy approach-denial lances and escorts.", [
      ship("Lead Carrier", 1, { drive: 6, sensor: 2, capture: 1, shield: 1 }),
      ship("Carrier", 2, { drive: 6, sensor: 2, capture: 1, shield: 1 }),
      ship("Lance", 2, { drive: 21, sensor: 3, laser: 9, shield: 2 }),
      ship("Escort", 3, HEAVY_ESCORT),
      ship("Laser Picket", 3, PICKET), ship("Probe", 5, PROBE), ship("Decoy", 4, DECOY), ship("Lookout", 1, LOOKOUT),
    ], "Two independent vanguards can threaten separate delivered approaches while three carriers race, excavate and extract. Keep one lance available for the decisive escape corridor.",
    "Lances match the carriers' acceleration but hold most of the guns. Denial depends on evidence and geometry, not a zone that automatically blocks passage."),
  ]);
  function failure(code, path, message, recovery, extra = {}) {
    return Object.assign(new Error(message), { code: "INVALID_COMMAND",
      issues: [{ code, path, message, recovery, ...extra }] });
  }
  function get(id) {
    const example = examples.find(entry => entry.id === id);
    if (!example) throw failure("FLEET_EXAMPLE_ID", "id", "Unknown fleet example.",
      "Inspect map facet catalogue without id for the finite public index.", { alternatives: examples.map(entry => entry.id) });
    return clone(example);
  }
  function cost(example, costs) {
    return example.ships.reduce((total, ship) => total + ship.count * Object.entries(ship.modules).reduce((sum, [type, count]) => {
      if (type === "hull" || !Object.hasOwn(costs, type) || !Number.isSafeInteger(count) || count < 0 ||
          !Number.isFinite(costs[type]) || costs[type] <= 0)
        throw failure("FLEET_EXAMPLE_HARDWARE", "ships.modules", "Example hardware is unavailable.",
          "Keep your custom fleet; use the current observation's module costs.");
      return sum + costs[type] * count;
    }, 0), 0);
  }
  const defaults = freeze({ 75: "terns-75", 125: "armed-pathfinders", 200: "terns-200", 300: "spearhead-300" });
  const round = (value, places = 3) => Math.round(value * 10 ** places) / 10 ** places;
  function acceleration(modules, physics) {
    const mass = physics.hull.mass + Object.entries(modules).reduce((sum, [type, count]) => sum + physics[type].mass * count, 0);
    return mass > 0 ? (modules.drive || 0) * physics.drive.maxForce / mass : 0;
  }
  // Rated launch acceleration per design (km/s²) and the share of points spent on drives.
  function profile(example, costs, physics) {
    const spent = cost(example, costs), drives = example.ships.reduce((n, ship) => n + ship.count * (ship.modules.drive || 0), 0);
    return { driveShare: round(drives * costs.drive / spent),
      hulls: example.ships.map(ship => ({ name: ship.name, count: ship.count, acceleration: round(acceleration(ship.modules, physics)) })) };
  }
  function index(costs, budget, physics) {
    return examples.filter(example => example.totalCost === budget).map(example => {
      const entry = { id: example.id, name: example.name, budget: example.totalCost, cost: cost(example, costs),
        shipCount: example.ships.reduce((n, ship) => n + ship.count, 0), role: example.role,
        affordable: cost(example, costs) === budget };
      if (!physics) return entry;
      const p = profile(example, costs, physics), rates = p.hulls.map(hull => hull.acceleration);
      return { ...entry, driveShare: p.driveShare, acceleration: [Math.min(...rates), Math.max(...rates)] };
    });
  }
  function instantiate(id, template, { side, costs, budget, phase, submitted = false }) {
    if (phase !== "deployment" || submitted) throw failure("FLEET_EXAMPLE_PHASE", "phase",
      "Fleet examples can be loaded only during unsealed assembly.", "Keep existing orders; assemble only at an unsealed deployment boundary.");
    const example = get(id), spent = cost(example, costs);
    if (spent !== budget || example.totalCost !== budget) throw failure("FLEET_EXAMPLE_BUDGET", "plan",
      `This doctrine is designed for ${example.totalCost} points and costs ${spent}; this match's allowance is ${budget}.`,
      "Inspect map facet catalogue for designs at this budget, or edit the fitted proposal; doctrines are never scaled.",
      { actual: spent, allowance: budget });
    if (!["a", "b"].includes(side) || !template?.ships?.[0]?.systems) throw failure("FLEET_EXAMPLE_TEMPLATE", "plan",
      "A current deployment template is required.", "Inspect map facet deployment for the complete current template.");
    const plan = clone(template), designs = example.ships.flatMap(ship =>
      Array.from({ length: ship.count }, (_, i) => ({ name: ship.name + (ship.count > 1 ? ` ${i + 1}` : ""), modules: ship.modules })));
    if (plan.arrivalGroups) plan.arrivalGroups = [plan.arrivalGroups[0]];
    plan.ships = designs.map((ship, i) => {
      const systems = clone(template.ships[0].systems);
      systems.deceiver.effect = ship.modules.deceiver ? "displace" : "none";
      shieldDefaults(systems, ship.modules);
      return { id: `${side}-${i + 1}`, name: ship.name, modules: clone(ship.modules), systems,
        offset: (i - (designs.length - 1) / 2) * Math.min(15000, 90000 / Math.max(1, designs.length - 1)),
        ...(plan.arrivalGroups ? { arrivalGroup: plan.arrivalGroups[0].id } : {}) };
    });
    return plan;
  }
  function shieldDefaults(systems, modules) {
    systems.shield.strategy = modules.shield && modules.laser ? "sync-open" : "steady";
    if (modules.shield && modules.laser) {
      systems.shield.syncSystem = "laser";
      systems.shield.schedule = clone(systems.laser.schedule || { period: 2, duty: 1, phase: 0 });
    }
    return systems;
  }
  return { examples, defaults, get, cost, profile, index, instantiate, shieldDefaults };
});
