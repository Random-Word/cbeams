"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict"), { spawn } = require("node:child_process");
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const project = path.resolve(__dirname, "..");
const [operation, directory] = process.argv.slice(2), root = directory && path.resolve(directory);
const stages = ["baseline-1", "single-copy-1", "single-copy-2", "baseline-2", "baseline-3", "single-copy-3"];
const limitBytes = 300 * 1024 ** 2, rssLimitBytes = 10 * 1024 ** 3;
function retained(dir) {
  return fs.readdirSync(dir).reduce((sum, name) => {
    const file = path.join(dir, name), stat = fs.lstatSync(file);
    return sum + (stat.isFile() ? stat.size : stat.isDirectory() && !stat.isSymbolicLink() ? retained(file) : 0);
  }, 0);
}
function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, "Pinned benchmark adapter changed: " + before);
  return source.replace(before, after);
}
function write(relative, bytes) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
}
function prepare() {
  assert.ok(root && !fs.existsSync(root), "Choose a fresh scoped output directory.");
  const { sourceFor, production } = require("./history-allocation-prototype.cjs");
  assert.ok([sourceFor("baseline"), sourceFor("one-copy")].includes(production),
    "Production must be the baseline or contain only the approved change.");
  const cacheRoot = path.join(project, ".test-work/turn-cost-profile/late-world-2");
  const fixtureRoot = path.join(project, ".test-work/turn-cost-profile/warm-opt-1");
  const host = fs.readFileSync(path.join(fixtureRoot, "candidate-system-service.cjs"), "utf8");
  assert.equal(sha(host), "51cf875b08cd123861dea90c82a37891c3e1d5124d9ecb21bd452aea2705b7d8");
  let driver = fs.readFileSync(path.join(__dirname, "warm-optimization-benchmark.cjs"), "utf8");
  assert.equal(sha(driver), "6afaede841260bd9d933557bbd519db46949836d76180f1340f54bda2ae76ced");
  const end = driver.indexOf("async function orchestrate() {");
  assert.ok(end > 0);
  driver = driver.slice(0, end) + "worker().catch(error => { console.error(error); process.exitCode = 1; });\n";
  driver = replaceOnce(driver, 'stage.startsWith("host-and-memo")', 'stage.startsWith("single-copy")');
  driver = replaceOnce(driver, "retained(root) <= 1024 ** 3", "retained(root) <= 300 * 1024 ** 2");
  driver = replaceOnce(driver, '"New benchmark scratch exceeds1GiB."', '"New benchmark scratch exceeds300MiB."');
  driver = replaceOnce(driver, 'Module.createRequire(path.resolve("system-service.cjs"))',
    'Module.createRequire(path.join(root, "sources", "system-service.cjs"))');
  driver = replaceOnce(driver, 'mod.require = request => request === "./match-storage.cjs" ? storage :',
    'mod.require = request => request === "./captain-model.js" ? graph.game.Captains :\n' +
    '    request === "./match-storage.cjs" ? storage :');
  driver = replaceOnce(driver, "result.pausedRuntimeHash = hashJSON(paused);",
    'result.pausedRuntimeHash = hashJSON(paused);\n' +
    '  result.rngHash = hashJSON(paused.runner.state.nodes.filter(node => node[0] === "rng"));');
  write("baseline-combat-model.js", sourceFor("baseline"));
  write("candidate-combat-model.js", sourceFor("one-copy"));
  write("candidate-system-service.cjs", host);
  // Freeze host dependencies once so concurrent unrelated edits cannot change a pair.
  for (const name of fs.readdirSync(project).filter(name => /\.(cjs|js)$/.test(name)))
    write(path.join("sources", name), fs.readFileSync(path.join(project, name)));
  write("sources/resource-budgets.json", fs.readFileSync(path.join(project, "resource-budgets.json")));
  for (const name of ["late-world-cache.cjs", "late-world-runtime.cjs"])
    write(path.join("sources", "tests", name), fs.readFileSync(path.join(__dirname, name)));
  write("sources/tests/history-single-copy-driver.cjs", driver);
  const expected = JSON.parse(fs.readFileSync(path.join(fixtureRoot, "phase-3-summary.json"))).exactProof;
  const manifest = { version: 1, preparedAt: new Date().toISOString(), cacheRoot, stages, expected,
    workerHeapMiB: 8192, rssLimitBytes, outputLimitBytes: limitBytes,
    minimumFreeDiskBytes: 10 * 1024 ** 3,
    officerScope: "Archived engine and captain modules, deterministic continue provider; new model-watch budgets and providers are excluded.",
    sourcePolicy: "Pinned archived execution graph plus the explicitly labelled single-copy combat override. Frozen host dependencies are identical in every run.",
    files: {} };
  function inventory(dir) {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name), stat = fs.lstatSync(file);
      if (stat.isDirectory()) inventory(file);
      else if (stat.isFile()) manifest.files[path.relative(root, file)] = { bytes: stat.size, sha256: sha(fs.readFileSync(file)) };
    }
  }
  inventory(root); write("manifest.json", JSON.stringify(manifest, null, 2));
  assert.ok(retained(root) < 200 * 1024 ** 2, "Preparation exceeds unapproved scratch budget.");
  console.log(JSON.stringify({ prepared: true, root, frozenBytes: retained(root),
    command: `node --max-old-space-size=512 tests/history-single-copy-warm.cjs run ${path.relative(project, root)}` }));
}
async function run() {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json")));
  assert.deepEqual(manifest.stages, stages);
  assert.equal(manifest.workerHeapMiB, 8192); assert.equal(manifest.rssLimitBytes, rssLimitBytes);
  for (const [name, item] of Object.entries(manifest.files))
    assert.equal(sha(fs.readFileSync(path.join(root, name))), item.sha256, name);
  for (const stage of stages) assert.ok(!fs.existsSync(path.join(root, stage)), "Refusing to rerun an existing stage.");
  const { spawnSync } = require("node:child_process");
  const guard = () => {
    const stat = fs.statfsSync(root);
    assert.ok(stat.bavail * stat.bsize >= manifest.minimumFreeDiskBytes, "Free disk below10GiB.");
    assert.ok(retained(root) <= limitBytes, "New benchmark output exceeds300MiB.");
  };
  const worker = path.join(root, "sources/tests/history-single-copy-driver.cjs");
  const deadline = Date.now() + 45 * 60 * 1000;
  for (const stage of stages) {
    guard();
    await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--max-old-space-size=8192", "--expose-gc", worker,
        "worker", manifest.cacheRoot, root, stage], { cwd: project, stdio: "inherit" });
      let failure;
      const timer = setInterval(() => {
        try {
          guard();
          assert.ok(Date.now() < deadline, "Six-run allocation slot exceeded45 minutes.");
          const sampled = spawnSync("ps", ["-o", "rss=", "-p", String(child.pid)], { encoding: "utf8" });
          if (sampled.error) throw sampled.error;
          if (sampled.status === 1) return;
          assert.equal(sampled.status, 0, "Could not sample worker RSS.");
          const kb = Number(sampled.stdout.trim());
          assert.ok(kb * 1024 <= rssLimitBytes, "Worker RSS exceeded10GiB.");
        } catch (error) { failure ||= error; child.kill("SIGTERM"); }
      }, 1000);
      child.once("error", error => { clearInterval(timer); reject(error); });
      child.once("exit", (code, signal) => {
        clearInterval(timer);
        failure ? reject(failure) : code === 0 ? resolve() : reject(new Error(`${stage} failed: ${code}/${signal}; no retry.`));
      });
    });
  }
  const results = stages.map(stage => JSON.parse(fs.readFileSync(path.join(root, stage, "proof.json"))));
  const proofKeys = [...Object.keys(manifest.expected), "rngHash"];
  for (const result of results) {
    assert.equal(result.warm.historicalAdvanceCalls, 0);
    for (const key of Object.keys(manifest.expected)) assert.deepEqual(result[key], manifest.expected[key], result.stage + ":" + key);
    for (const key of proofKeys) assert.deepEqual(result[key], results[0][key], result.stage + ":" + key);
    assert.equal(result.source.actualHostSHA256, "51cf875b08cd123861dea90c82a37891c3e1d5124d9ecb21bd452aea2705b7d8");
    assert.equal(result.source.combatSHA256, manifest.files[result.stage.startsWith("single-copy") ?
      "candidate-combat-model.js" : "baseline-combat-model.js"].sha256);
    if (result.stage.startsWith("single-copy")) assert.notEqual(result.source.actualBuildId, result.source.archivedBuildId);
  }
  const pairs = [1, 2, 3].map(index => {
    const a = results.find(result => result.stage === `baseline-${index}`);
    const b = results.find(result => result.stage === `single-copy-${index}`);
    return { index, order: index === 2 ? "BA" : "AB", advanceWallMsSaved: a.advance.wallMs - b.advance.wallMs,
      advanceCPUMsSaved: a.advance.cpuMs - b.advance.cpuMs, submitWallMsSaved: a.wallMs - b.wallMs,
      submitCPUMsSaved: a.cpuMs - b.cpuMs, allocatedBytesSaved: a.estimatedAllocatedBytes - b.estimatedAllocatedBytes };
  });
  write("comparison.json", JSON.stringify({ exact: true, pairs, results, sourcePolicy: manifest.sourcePolicy,
    note: "Three sequential AB/BA/AB pairs, identical profiling and pinned host. Not a statistical confidence claim." }, null, 2));
  guard(); console.log(JSON.stringify({ exact: true, pairs }));
}
if (require.main === module) {
  Promise.resolve().then(() => {
    assert.ok(["prepare", "run"].includes(operation) && root,
      "Usage: node tests/history-single-copy-warm.cjs prepare|run <fresh-output>");
    return operation === "prepare" ? prepare() : run();
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
module.exports = { replaceOnce, stages, limitBytes, rssLimitBytes };
