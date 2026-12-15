"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const OrdinaryRules = require("../ordinary-rules.js");
const System = require("../system-model.js");

test("the live engine accepts only the current ordinary rules", () => {
  const { DEFAULT_VERSION, supportedVersions, forVersion } = OrdinaryRules;
  assert.equal(DEFAULT_VERSION, 21);
  assert.deepEqual(supportedVersions, [21]);
  assert.ok(Object.isFrozen(supportedVersions));
  assert.equal(System.create().rulesVersion, DEFAULT_VERSION);
  const law = forVersion(DEFAULT_VERSION);
  assert.deepEqual(law.fusePolicies, ["strike-armed-v1"]);
  assert.deepEqual(law.skirmishScenarios, ["skirmish-v1", "skirmish-v2", "skirmish-v3"]);
  assert.equal(law.jamCeiling, 120);
  assert.equal(law.maxTaskBands, 7);
  assert.equal(law.automaticAllocation, true);
  for (const rulesVersion of [17, 18, 19, 20, 22, "21", null]) {
    assert.equal(forVersion(rulesVersion), null);
    assert.throws(() => System.create(undefined, undefined, { rulesVersion }), /rulesVersion must be 21/);
  }
});

test("cached rules retain immutable views across ticks and refresh changed match configuration", () => {
  const world = System.create(1573, 73, { scenario: "skirmish-v3" });
  const first = System.rulesFor(world);
  world.time += 60;
  assert.equal(System.rulesFor(world), first);
  assert.throws(() => { first.sensing.jamCeiling = 0; }, TypeError);
  assert.throws(() => { first.scenario.id = "skirmish-v1"; }, TypeError);
  world.rules.budget = 75;
  world.rules.timeLimit = 4600;
  world.skirmish.securedAt = 60;
  const changed = System.rulesFor(world);
  assert.equal(changed.budget, 75);
  assert.equal(changed.simulatedTimeLimit, 4600);
  assert.equal(changed.scenario.securedAt, 60);
  assert.equal(first.simulatedTimeLimit, 4500);
  assert.equal(first.scenario.securedAt, undefined);
  delete world.rules.timeLimit;
  world.objectives.total = 3;
  world.objectives.target = 2;
  world.rules = { ...world.rules, budget: 125 };
  const replaced = System.rulesFor(world);
  assert.equal(replaced.simulatedTimeLimit, undefined);
  assert.deepEqual([replaced.budget, replaced.relicCount, replaced.victoryTarget], [125, 3, 2]);
});

test("match creation rejects retired rules before starting a live match", async t => {
  const { randomUUID } = require("node:crypto");
  const { createGameServer } = require("../game-server.cjs");
  const dir = path.join(__dirname, "..", ".test-work", "single-ruleset-" + randomUUID());
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const server = createGameServer({ logDir: dir });
  t.after(async () => { await server.shutdown(); fs.rmSync(dir, { recursive: true, force: true }); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const create = options => fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: JSON.stringify({ controllers: { a: "external", b: "heuristic" }, patternSorties: true, ...options }) });
  for (const rulesVersion of [17, 18, 19, 20]) {
    const response = await create({ rulesVersion });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /rulesVersion must be 21/);
  }
  const response = await create({});
  assert.equal(response.status, 201);
  const { matchId, players } = await response.json();
  const observation = await (await fetch(url + `/api/system/matches/${matchId}`,
    { headers: { Authorization: `Bearer ${players.a.token}` } })).json();
  assert.equal(observation.rules.version, OrdinaryRules.DEFAULT_VERSION);
  assert.equal(observation.patternSorties, true);
});

test("test and tool fixtures do not pin retired ordinary rules", () => {
  const root = path.resolve(__dirname, ".."), invalid = [];
  const pin = /\brulesVersion\b["']?\s*\]?\s*[:=]\s*([+-]?(?:0[xob][\da-f_]+|(?:\d[\d_]*(?:\.[\d_]*)?|\.[\d_]+)(?:e[+-]?[\d_]+)?))\b/gi;
  function scan(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) scan(file);
      const fixture = /\.jsonl?$/.test(file) && (
        file.split(path.sep).includes("fixtures") || /^fixture[.-]/.test(entry.name));
      if (!entry.isFile() || file === __filename || !(/\.[cm]?js$/.test(file) || fixture)) continue;
      const text = fs.readFileSync(file, "utf8");
      for (const match of text.matchAll(pin)) if (Number(match[1].replaceAll("_", "")) < OrdinaryRules.DEFAULT_VERSION)
        invalid.push(`${path.relative(root, file)}:${text.slice(0, match.index).split("\n").length}: ${match[0]}`);
    }
  }
  for (const dir of ["tests", "tools"]) scan(path.join(root, dir));
  assert.deepEqual(invalid, []);
});
