"use strict";
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module"), assert = require("node:assert/strict");
const filename = path.resolve(__dirname, "../../system-model.js");

function analyze(input) {
  const source = fs.readFileSync(filename, "utf8");
  const accumulator = "paths[i].propulsion.deltaV += mass(s) > 0 ? thrust / mass(s) * dt : 0;";
  assert.equal(source.split(accumulator).length, 2);
  const probe = new Module(filename, module);
  probe.paths = Module._nodeModulePaths(path.dirname(filename));
  probe._compile(source.replace(accumulator, accumulator + `
      const key = s.flightProgress?.status === "complete" ? "afterFinalGoal" : String(s.flightProgress?.index ?? 0);
      const work = (paths[i].propulsion.legWork ||= {});
      const bin = work[key] ||= { start: copy.time, duration: 0, deltaV: 0, netX: 0, netY: 0, thrustSeconds: 0, reversals: 0, steps: 0 };
      const ax = mass(s) > 0 ? force.x / mass(s) : 0, ay = mass(s) > 0 ? force.y / mass(s) : 0;
      bin.duration += dt; bin.deltaV += mass(s) > 0 ? thrust / mass(s) * dt : 0;
      bin.netX += ax * dt; bin.netY += ay * dt; bin.steps++;
      if (thrust > 1e-12) {
        bin.thrustSeconds += dt;
        if (bin.last && bin.last.end === copy.time && ax * bin.last.ax + ay * bin.last.ay < 0) bin.reversals++;
        bin.last = { ax, ay, end: copy.time + dt };
      }
    `), filename);
  const model = probe.exports, world = model.create(input.seed, 12);
  Object.assign(world, { ships: input.own, bodies: input.bodies, time: input.start, mode: input.mode, phase: "planning" });
  world.intel.a.contacts = input.contacts; world.intel.a.fix = input.fix;
  const result = model.preview(world, "a", input.command, { horizon: input.path.points.at(-1).time - input.start });
  const measured = result.paths.find(p => p.id === input.path.id);
  const work = measured.propulsion.legWork;
  delete measured.propulsion.legWork;
  assert.deepEqual(measured, input.path, "instrumentation must reproduce the exact canonical preview, not a different prefix integration");
  for (const bin of Object.values(work)) {
    delete bin.last; bin.netImpulse = Math.hypot(bin.netX, bin.netY);
    bin.meanAcceleration = bin.deltaV / bin.duration;
  }
  const arrival = measured.transitions.at(-1).time;
  const sweep = points => {
    let net = 0, absolute = 0;
    for (let i = 1; i < points.length; i++) {
      const difference = Math.atan2(points[i].y, points[i].x) - Math.atan2(points[i - 1].y, points[i - 1].x);
      const angle = Math.atan2(Math.sin(difference), Math.cos(difference));
      net += angle; absolute += Math.abs(angle);
    }
    return { netDegrees: net * 180 / Math.PI, absoluteDegrees: absolute * 180 / Math.PI };
  };
  return { seed: input.seed, command: input.command, forecast: {
    start: input.start, end: result.end, deltaV: measured.propulsion.deltaV, status: measured.status,
    transitions: measured.transitions }, work,
    sampledStarCenteredSweep: {
      beforeArrival: sweep(measured.points.filter(p => p.layer === 0 && p.time <= arrival)),
      afterArrival: sweep(measured.points.filter(p => p.layer === 0 && p.time >= arrival)) },
    bodies: input.bodies.map(b => ({ id: b.id, name: b.name, mu: b.mu, radius: b.radius,
      orbitRadius: b.orbitRadius, period: b.period })),
    path: measured.points,
    method: "Read-only in-memory impulse counters in the existing preview loop, replaying public geometry and own initial poses. Exact deep equality with the canonical preview is mandatory; no engine file or physical integration changes." };
}
module.exports = { analyze };
