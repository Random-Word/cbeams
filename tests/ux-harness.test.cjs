"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const { run, parse, playwright } = require("./ux/run.cjs");
const { collectNotices, checkWarnings } = require("./ux/warnings.cjs");

test("UX harness accepts desktop viewports only", () => {
  assert.deepEqual(parse(["--viewport", "1920x1080"]).viewport, { width: 1920, height: 1080 });
  assert.deepEqual(parse(["--viewport", "2560x1440"]).viewport, { width: 2560, height: 1440 });
  for (const size of ["1919x1080", "1920x1079", "820x1000"])
    assert.throws(() => parse(["--viewport", size]), /Minimum supported viewport/);
  assert.throws(() => parse(["--viewport", "invalid"]), /Viewport must be/);
});

test("undeclared visible warnings fail; explicit matching warnings pass without hiding unrelated failures", () => {
  const notices = [{ selector: "#error", severity: "warning", text: "The projected trajectory intersects Cinder's surface." },
    { selector: "#commitState", severity: "warning", text: "DRAFT · needs correction" },
    { selector: "#status", severity: "status", text: "STRATEGIC / 0" }];
  assert.match(checkWarnings(notices).error, /Undeclared.*#error.*Cinder/s);
  const expected = checkWarnings(notices, [/intersects Cinder/, /needs correction/]);
  assert.equal(expected.error, null); assert.ok(expected.warnings.every(w => w.expected));
  assert.match(checkWarnings(notices, [/PROTOTYPE/]).error, /Undeclared.*intersects/s);
  assert.match(checkWarnings([], [/PROTOTYPE/]).error, /Expected warnings not shown/);
  assert.equal(checkWarnings([{ severity: "warning", text: "PROTOTYPE" }, { severity: "warning", text: "PROTOTYPE · cannot seal" }], [/PROTOTYPE/g]).error, null);
  assert.throws(() => checkWarnings([], [{}]), /expect.warnings/);
});

test("warning collection records visible alerts/status, invalid commits and failed saves, not hidden or harness text", { skip: !playwright() }, async () => {
  const browser = await launch(playwright());
  try {
    const page = await browser.newPage();
    await page.setContent(`<div id="error" role="alert">SAVE BLOCKED: boundary not saved.</div>
      <span id="commitState">DRAFT · needs correction</span><span role="status">STRATEGIC / 0</span>
      <section hidden><div role="alert">hidden failure</div></section>
      <span data-ux-harness role="alert">harness failure</span>
      <label>Range<input aria-invalid="true"></label><span class="prototype-warning">PROTOTYPE</span>`);
    const notices = await collectNotices(page);
    assert.equal(notices.length, 5);
    assert.equal(notices.filter(n => n.severity === "warning").length, 4);
    assert.ok(notices.some(n => /not saved/.test(n.text)));
    assert.ok(notices.some(n => n.selector === "#commitState"));
    assert.ok(notices.every(n => !/hidden failure|harness failure/.test(n.text)));
    assert.equal(checkWarnings(notices, [/SAVE BLOCKED/, /needs correction/, /Invalid field: Range/, /PROTOTYPE/]).error, null);
  } finally { await browser.close(); }
});

test("UX harness records a scenario and publishes a local review", { skip: !playwright(), timeout: 120000 }, async () => {
  const base = path.resolve(__dirname, "../ux-runs"); await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(path.join(base, "smoke-"));
  try {
    const result = await run({ names: ["deployment-assembly"], out: dir, slow: 0 });
    assert.equal(result.status, "passed", JSON.stringify(result.scenarios));
    const manifest = JSON.parse(await fs.readFile(path.join(dir, "manifest.json"), "utf8"));
    assert.equal(manifest.scenarios.length, 1);
    assert.deepEqual(manifest.scenarios[0].viewport, { width: 1920, height: 1080 });
    for (const file of ["index.html", "ai-review.md", manifest.scenarios[0].video])
      assert.ok((await fs.stat(path.join(dir, file))).size > 0, file);
    assert.ok(manifest.scenarios[0].steps.every(s => s.endMs >= s.startMs && s.status === "passed"));
    const steps = manifest.scenarios[0].steps;
    assert.ok(steps.slice(0, -1).every(s => s.warnings.length === 0), "assembly produces no warnings");
    assert.deepEqual(steps.at(-1).warnings.map(w => w.selector).sort(), ["#fireControlStatus", "#missionNote"]);
    assert.ok(steps.at(-1).warnings.every(w => w.expected));
    assert.doesNotMatch(await fs.readFile(path.join(dir, "ai-review.md"), "utf8"), /EXPECTED warning #deploymentPrototype: PROTOTYPE/);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
