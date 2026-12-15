"use strict";
const System = require("../system-model.js");
const Play = require("../play-state.js");

const usage = `node tools/match-variations.cjs [firstSeed=9600] [candidates=96]
Select three distinct Relic Run maps using only public deployment geometry.
Compact minimizes the longest site separation. Dispersed maximizes the shortest.
Crossing favors opposing approach directions with similar estimated transit times.
Pass each run object to skirmish-run.cjs run() or use its CLI flags with your own
--dir and models. No game starts, player briefing changes or model calls here.`;

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const sync = 600;
function measure(seed, relicSeed) {
  const world = System.create(seed, relicSeed, { deploymentBudgetPolicy: "exact-v1", decisionCadence: "fixed-planning" });
  const observation = System.observe(world, "a"), view = Play.commander(observation);
  const { radius, layer } = observation.arrival;
  const exits = new Map(observation.gateways.filter(g => g.layer === 0).map(g => [g.id, g]));
  function approach(side, body) {
    const angle = observation.deploymentZones[side].centre;
    const reference = { id: side, layer, x: radius * Math.cos(angle), y: radius * Math.sin(angle), acceleration: .66 };
    const route = Play.publicRoutes(view, reference, body.id).routes[0];
    const exit = exits.get(route.exitNodeId);
    return { seconds: Math.round(route.transitSeconds), exit: exit.id, heading: Math.atan2(body.y - exit.y, body.x - exit.x) };
  }
  const bodies = view.publicRelicSites.map(site => view.bodies.find(b => b.id === site.bodyId));
  const sites = bodies.map(body => {
    const a = approach("a", body), b = approach("b", body);
    const angle = Math.round(Math.acos(Math.cos(a.heading - b.heading)) * 180 / Math.PI);
    return { bodyId: body.id, name: body.name, seconds: [a.seconds, b.seconds], exits: [a.exit, b.exit], angle };
  });
  const separations = bodies.map((body, i) => Math.round(distance(body, bodies[(i + 1) % bodies.length])));
  // Two extractions win. Screen out large opening asymmetries, not individual home sites.
  const second = side => sites.map(s => s.seconds[side]).sort((a, b) => a - b)[1];
  return { run: { scenario: "relic-run", seed, relicSeed }, sites,
    nearestKm: Math.min(...separations), farthestKm: Math.max(...separations),
    secondSiteGapSeconds: Math.abs(second(0) - second(1)) };
}

function select(pool) {
  const eligible = pool.filter(m => m.secondSiteGapSeconds <= sync);
  const selected = [];
  function pick(profile, score) {
    const best = eligible.filter(m => !selected.some(s => s.run.seed === m.run.seed))
      .sort((a, b) => score(b) - score(a) || a.run.seed - b.run.seed)[0];
    if (!best || !Number.isFinite(score(best)))
      throw Error(`No distinct ${profile} map in this sample. Increase candidates or change firstSeed.`);
    selected.push({ profile, ...best });
  }
  pick("crossing", m => Math.max(...m.sites.map(({ angle, seconds: [a, b] }) =>
    angle >= 90 && Math.abs(a - b) <= sync ? angle * (1 - Math.abs(a - b) / sync) : -Infinity)));
  pick("compact", m => -m.farthestKm);
  pick("dispersed", m => m.nearestKm);
  return selected;
}

function sample(firstSeed = 9600, count = 96) {
  if (!Number.isInteger(firstSeed) || firstSeed < 0 || !Number.isInteger(count) ||
      count < 3 || count > 1024 || firstSeed + count > 2 ** 32) throw Error(usage);
  const pool = Array.from({ length: count }, (_, i) => {
    const seed = firstSeed + i;
    return measure(seed, (seed ^ 0x9e3779b9) >>> 0);
  });
  return { firstSeed, count,
    basis: "A/B estimates in seconds from arc centers, 0.66 km/s², publicRoutes at deployment. Angle in degrees between final legs. Second-site gap at most 600 s. Not a flight forecast or balance guarantee.",
    maps: select(pool) };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  try {
    if (args.length > 2) throw Error(usage);
    if (args.includes("--help")) console.log(usage);
    else {
      const result = sample(...args.map(Number));
      for (const m of result.maps)
        m.flags = `--scenario relic-run --seed ${m.run.seed} --relic-seed ${m.run.relicSeed}`;
      console.log(JSON.stringify(result, null, 2));
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { measure, select, sample };
