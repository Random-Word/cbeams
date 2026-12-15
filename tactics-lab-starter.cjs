"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const Lab = require("./tactics-lab.cjs");
function starters(seeds = [1573, 73129, 27319, 41, 97, 31415, 92653, 2026]) {
  const systems = (heading, width = 1.2, strategy = "sync-open") => ({
    sensor: { mode: "fixed", active: true, heading, width: .7, schedule: { period: 2, duty: 1, phase: 0 } },
    shield: { mode: "fixed", heading, width, strategy } });
  const hull = (id, modules, heading, extra = {}) => ({ id, modules, systems: systems(heading), ...extra });
  const enemy = () => [hull("gun-1", { drive: 8, sensor: 2, laser: 3, shield: 1 }, Math.PI),
    hull("gun-2", { drive: 8, sensor: 2, laser: 3, shield: 1 }, Math.PI)];
  const base = (id, hypothesis, a, b, geometry = {}) => ({ version: 1, id, hypothesis, seeds,
    case: { rulesVersion: 21, duration: 120, geometry: { range: 1200, spacing: 40, ...geometry },
      sides: { a: { fleet: a }, b: { fleet: b } } } });
  const concentration = base("concentration", "Does splitting the same 39 points of hardware improve a lone heavy's fight against a concentrated 46-point pair?",
    [hull("heavy", { drive: 17, sensor: 2, laser: 4, shield: 3 }, 0)], enemy());
  concentration.variants = [{ id: "lone-39", patch: {} }, { id: "pair-39", patch: { sides: { a: { fleet: [
    hull("gun-1", { drive: 8, sensor: 1, laser: 2, shield: 2 }, 0),
    hull("gun-2", { drive: 9, sensor: 1, laser: 2, shield: 1 }, 0)] } } } }];
  const shield = base("shield-width", "Do narrow steady shields withstand focused laser fire better than full-circle shields on identical unarmed hulls?",
    [hull("defender", { drive: 8, sensor: 2, shield: 3 }, 0, {
      systems: systems(0, .4, "steady"), captain: { preset: "hold-site", params: { facing: "keep" } } })],
    [hull("battery", { drive: 10, sensor: 2, laser: 4, shield: 2 }, Math.PI)]);
  shield.variants = [{ id: "narrow", patch: {} }, { id: "full-circle", patch: { sides: { a: { fleet: [
    hull("defender", { drive: 8, sensor: 2, shield: 3 }, 0, {
      systems: systems(0, 2 * Math.PI, "steady"), captain: { preset: "hold-site", params: { facing: "keep" } } })] } } } }];
  const sensing = base("sensor-picket", "Can one dedicated sensor picket support two sensorless gunships as effectively as distributing the same sensors/drives among two self-sensing gunships?",
    [hull("gun-1", { drive: 8, sensor: 2, laser: 2, shield: 1 }, 0),
      hull("gun-2", { drive: 8, sensor: 2, laser: 2, shield: 1 }, 0)], enemy());
  sensing.variants = [{ id: "self-sensing", patch: {} }, { id: "picket", patch: { sides: { a: { fleet: [
    hull("gun-1", { drive: 6, laser: 2, shield: 1 }, 0),
    hull("picket", { drive: 4, sensor: 4 }, 0),
    hull("gun-2", { drive: 6, laser: 2, shield: 1 }, 0)] } } } }];
  const gate = { doctrine: "in-reach", reviewSeconds: 5,
    authority: { flightModes: [], systems: ["laser"], moduleMissions: true, moduleSystems: ["laser"] },
    doctrines: [{ id: "in-reach", description: "Enable lasers when a fresh same-layer ranged contact is within 2,000 km; hold fire otherwise.",
      source: `(s)=>{const ready=s.contacts.some(c=>c.layer===s.own.layer&&c.ranged&&c.age<=8&&c.range<=2000);return s.merge({systems:{laser:{enabled:ready}}},s.modules("laser").map(m=>m.set({enabled:ready})));}` }] };
  const fire = base("fire-discipline", "Does an explicit captain 2000 km range gate improve on ordinary weapons-free during a closing encounter? Current runtime may already enforce reach.",
    [hull("gun", { drive: 12, sensor: 3, laser: 4, shield: 3 }, 0)],
    [hull("gun", { drive: 12, sensor: 3, laser: 4, shield: 3 }, Math.PI)],
    { range: 2800, relativeVelocity: { x: -30, y: 0 } });
  fire.variants = [{ id: "weapons-free", patch: {} }, { id: "captain-range-gate", patch: { sides: { a: { fleet: [
    hull("gun", { drive: 12, sensor: 3, laser: 4, shield: 3 }, 0, {
      systems: { ...systems(0), laser: { enabled: false } }, captain: gate })] } } } }];
  const probe = base("probe-return", "Does placing a paid sensor probe near a gunship change automatic fire effectiveness compared with spatially resolved returns? Same hardware, different formation spacing.",
    [hull("gun", { drive: 12, sensor: 3, laser: 4, shield: 3 }, 0)],
    [hull("gun", { drive: 12, sensor: 2, laser: 4, shield: 3 }, Math.PI),
      hull("probe", { drive: 1, sensor: 1 }, Math.PI)]);
  probe.variants = [{ id: "close-probe", patch: { geometry: { spacing: 5 } } },
    { id: "separated-probe", patch: { geometry: { spacing: 100 } } }];
  return [concentration, shield, sensing, fire, probe];
}
async function main(args) {
  if (args.includes("--help")) return console.log("node tactics-lab-starter.cjs --out NEW_DIR [--workers 1..8]\nFive controlled hypotheses, two variants each, eight paired seeds (80 engagements).");
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!["--out", "--workers"].includes(args[i]) || !args[i + 1] || options[args[i]]) throw new Error("Use --out NEW_DIR [--workers 1..8]");
    options[args[i]] = args[i + 1];
  }
  if (!options["--out"]) throw new Error("--out NEW_DIR is required");
  const dir = path.resolve(options["--out"]);
  await fs.mkdir(path.dirname(dir), { recursive: true, mode: 0o700 });
  await fs.mkdir(dir, { mode: 0o700 });
  const reports = [];
  for (const spec of starters()) {
    const report = await Lab.run(spec, { out: path.join(dir, spec.id), workers: Number(options["--workers"] ?? 2) });
    reports.push(report);
    console.log(`\n${spec.id}\n${Lab.markdown(report)}`);
    if (report.status !== "complete") process.exitCode = 1;
  }
  const summary = { version: 1, status: reports.every(r => r.status === "complete") ? "complete" : "incomplete",
    engagements: reports.reduce((n, r) => n + r.engagements, 0), hypotheses: reports.map(({ runs, ...report }) => report) };
  await fs.writeFile(path.join(dir, "suite-results.json"), Lab.compact(summary, Lab.LIMITS.reportBytes), { flag: "wx", mode: 0o600 });
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ code: error.code ?? "TACTICS_FAILED", message: String(error.message).slice(0, 500) }));
  process.exitCode = 1;
});
module.exports = { starters };
