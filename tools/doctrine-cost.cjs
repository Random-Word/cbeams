#!/usr/bin/env node
"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const D = require("../captain-doctrine.cjs"), C = require("../captain-model.js");
const Orders = require("../captain-orders.js"), Commands = require("../play-commands.js");
const H = require("./doctrine-writability.cjs");
const SOURCE = `(s)=>{const cs=s.contacts.filter(c=>c.ranged&&c.age<=30&&c.has("laser")).sort((a,b)=>a.range-b.range);
return s.merge(s.modules("shield").map((m,i)=>cs[i]?m.aim(cs[i],{width:.2}):{}));}`;
function run({ out, iterations = 2000, late = ".test-work/perf-copy/fixture", combat = ".test-work/combat-hot/fixture" } = {}) {
  const root = path.resolve(__dirname, "..");
  if (!out || !Number.isInteger(iterations) || iterations < 100 || iterations > 20000)
    throw new Error("Use --out DIR [--iterations 100..20000].");
  const local = dir => {
    const target = path.resolve(dir);
    if (!target.startsWith(root + path.sep)) throw new Error("Artifacts and fixtures must remain in this worktree.");
    return target;
  };
  out = local(out); late = local(late); combat = local(combat);
  if (fs.existsSync(path.join(out, "report.json"))) throw new Error("Preserve the previous measurement; choose a fresh --out directory.");
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  const views = H.fixtures(), dense = structuredClone(views[0]);
  dense.contacts = Array.from({ length: 128 }, (_, i) => ({ ...dense.contacts[i % dense.contacts.length], id: `c-${i}` }));
  const rows = [], unusedContactsControl = [];
  for (const [id, packet] of [["quiet", views[1]], ["six-contacts", views[0]], ["128-contacts", dense]]) {
    const program = Orders.compile({ doctrine: "cover", doctrines: [{ id: "cover", source: SOURCE }] }, packet.own);
    const definition = program.doctrines[0], p = { ...packet, standingOrders: program };
    const invoke = () => {
      const result = D.run(definition, p, {}, patch => {
        if (!Object.keys(patch).length) return;
        C.authorize({ kind: "propose", orders: patch }, p);
        C.validateOrders(patch);
        for (const [moduleId, settings] of Object.entries(patch.moduleMissions || {}))
          Commands.validate(settings, Commands.settings[packet.own.inventory.find(m => m.id === moduleId).type]);
      });
      if (result.error) throw Object.assign(new Error(result.error.message), { code: result.error.code });
      return result;
    };
    for (let i=0; i<100; i++) invoke();
    D.timing(true);
    const cpu = process.cpuUsage(), rssBefore = process.memoryUsage().rss;
    let fuel;
    for (let i=0; i<iterations; i++) fuel = invoke().fuel;
    rows.push({ fixture: id, calls: iterations, fuel, ...D.timing(), cpuMicros: process.cpuUsage(cpu),
      processRSSBefore: rssBefore, processRSSAfter: process.memoryUsage().rss });
    D.timing(false);
    const hold = {id:"unused-input-control",source:"s=>s.hold()"};
    for(let i=0;i<100;i++)D.run(hold,p,{});
    D.timing(true);
    for(let i=0;i<iterations;i++)D.run(hold,p,{});
    unusedContactsControl.push({fixture:id,...D.timing()});
    D.timing(false);
  }
  const expected = [
    ["relic-late@1", late, ["fixture.json", "saves/2c89c15d-2b12-46ae-9e90-92b8cd83d15d/33-c7f7ae10-530c-483d-a421-02cbe1cd1f05.bin.gz"]],
    ...[12,13].map(turn => [`relic-combat@1/turn-${turn}`, combat, [`turn-${turn}/sealed-manifest.json`]]),
  ];
  const report = { schema: "doctrine-cost/2", originalPrototypeBase: "971c4a31f", mergedBase: "07e41c0cc",
    candidateBase: execFileSync("git", ["rev-parse","HEAD"], { cwd: root, encoding: "utf8" }).trim(),
    candidateDirty: !!execFileSync("git", ["status","--porcelain"], { cwd: root, encoding: "utf8" }).trim(),
    sourceFiles: Object.fromEntries(["captain-doctrine.cjs","captain-model.js","play-commands.js","tools/doctrine-cost.cjs"].map(name =>
      [name, crypto.createHash("sha256").update(fs.readFileSync(path.join(root,name))).digest("hex")])),
    sourceSha256: crypto.createHash("sha256").update(SOURCE).digest("hex"), policy: D.VERSION,
    invocationScope: "Synthetic independent receiver-local review invocations; lazy view projection, metered compiled JS, output copy, authority and structural validation. Excludes physical forecasts, caller packet construction, cadence/engine integration, providers and recording. Fresh state/view each call; no warmup/compile samples or cross-invocation memoization.",
    invocations: rows, unusedContactsControl, workloads: expected.map(([id, dir, files]) => ({
      id, fixtureDirectory: path.relative(root, dir), missing: files.filter(file => !fs.existsSync(path.join(dir, file))),
      status: "INCOMPLETE", interleavedPairs: 0, requiredPairs: 3, medianAddedMsPerSimSecond: null,
      overheadPercent: null, targetAccepted: false,
      reason: files.some(file => !fs.existsSync(path.join(dir, file))) ?
        "Required immutable recorded fixture unavailable here. tools/doctrine-workload.cjs measures a separately labelled ten-armed-hull fallback, not this workload." :
        "Fixtures located; active-doctrine replay must be separately recorded before a paired comparison. No cost accepted from invocation microbenchmarks.",
    })) };
  fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report,null,2)+"\n", { mode: 0o600 });
  return report;
}
if (require.main === module) {
  const options = {}, args = process.argv.slice(2);
  for (let i=0;i<args.length;i++) {
    const key = { "--out":"out", "--iterations":"iterations", "--late":"late", "--combat":"combat" }[args[i]];
    if (!key) throw new Error("Unknown doctrine cost option: "+args[i]);
    options[key] = key === "iterations" ? Number(args[++i]) : args[++i];
  }
  try { const r = run(options); console.log(JSON.stringify({ invocations: r.invocations, workloads: r.workloads },null,2)); }
  catch (e) { console.error(e.code || e.message); process.exitCode = 1; }
}
module.exports = { run, SOURCE };
