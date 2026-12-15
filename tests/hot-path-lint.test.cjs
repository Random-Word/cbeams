"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Lint = require("../tools/lint-hot-paths.cjs");
const Snap = require("../json-snapshot.js");
const Targeting = require("../contact-targeting.js");
const Fleet = require("../fleet-intelligence.js");

test("repository passes strict hot-path lint with zero violations", () => {
  const { files, findings, parser } = Lint.lintRepo();
  assert.equal(parser, "acorn");
  assert.ok(files.length >= 100, `expected full repo scan, saw ${files.length} files`);
  assert.deepEqual(findings, []);
});

test("Tier-1 hot-module rule bans all JSON and structuredClone forms across .js and hot .cjs with zero comment bypasses", () => {
  const cases = [
    "const s = JSON.stringify(x);",
    "const o = JSON.parse(s);",
    "const s = JSON?.stringify(x);",
    "const s = JSON['stringify'](x);",
    "const { stringify } = JSON;",
    "const j = JSON; j.stringify(x);",
    "const o = { JSON };",
    "const s = globalThis.JSON.stringify(x);",
    "const s = globalThis['JSON'].parse(x);",
    "const s = window.JSON.stringify(x);",
    "const s = self.JSON.parse(x);",
    "const s = global.JSON.stringify(x);",
    "const c = structuredClone(x);",
    "const c = globalThis.structuredClone(x);",
    "const c = globalThis['structuredClone'](x);",
    // Comment-based bypasses MUST NOT suppress violations.
    "// eslint-disable-next-line\nconst s = JSON.stringify(x);",
    "/* lint-disable hot-no-json-or-clone */\nconst c = structuredClone(x);",
    "// cbeams-lint-ignore\nconst o = JSON.parse(s);",
  ];
  for (const code of cases) {
    for (const file of ["system-model.js", "new-physics-kernel.js", "replay-sampling.cjs", "captain-mutual-aid.cjs"]) {
      const findings = Lint.lintSource(code, file);
      const finding = findings.find(f => f.rule === "hot-no-json-or-clone");
      assert.ok(finding, `expected hot-no-json-or-clone for ${file}: ${code}`);
      assert.match(finding.message, /deep cloning dominated numerical kernels in two failed engine rewrites/i);
      assert.match(finding.message, /owned or frozen records.*caller-owned scratch.*shallow projection.*escape boundary/);
      assert.doesNotMatch(finding.message, /json-snapshot\.js|cloneJSON/);
    }
  }
  // Safe mentions in comments, strings, or non-global property names must not false-positive.
  const allowed = [
    "// JSON.stringify and structuredClone are banned here\nconst a = 'JSON.parse(JSON.stringify(x))';",
    "const cfg = { JSON: 1, structuredClone: 2 }; const v = cfg.JSON + cfg.structuredClone;",
  ];
  for (const code of allowed) {
    assert.deepEqual(Lint.lintSource(code, "combat-model.js"), []);
  }
});

test("Tier-1 rejects deep snapshots regardless of local clone helper names", () => {
  const cases = [
    "const { cloneJSON } = require('./json-snapshot.js'); cloneJSON(input);",
    "const { cloneJSON: clone } = require('./json-snapshot.js'); clone(input);",
    "const { cloneJSON: copy } = require('./json-snapshot'); copy(input);",
    "function f(input) { return copy(input); } const { cloneJSON: copy } = require('./json-snapshot.js');",
    "const snapshot = require('./json-snapshot.js'); snapshot['cloneJSONWork']?.(input);",
    "const copy = require('./json-snapshot.js').cloneJSON; const duplicate = copy; duplicate(input);",
    "require('./json-snapshot.js').cloneJSONWork(input);",
    "const snap = require('./json-snapshot.js'); let copy; ({ cloneJSON: copy } = snap); copy(input);",
    "import { cloneJSONWork as copy } from './json-snapshot.js'; copy(input);",
    "const { cloneJSON: copy } = require('./json-snapshot.js'); copy.call(null, input);",
  ];
  for (const code of cases) {
    for (const file of ["combat-model.js", "system-validation.js", "new-kernel.js", "replay-sampling.cjs"]) {
      const findings = Lint.lintSource(code, file).filter(f => f.rule === "hot-no-deep-clone");
      assert.equal(findings.length, 1, `${file}: ${code}`);
      assert.match(findings[0].message, /traverses and allocates.*shallow projection/);
    }
    assert.ok(!Lint.lintSource(code, "game.js").some(f => f.rule === "hot-no-deep-clone"));
  }
  const scoped = "const { cloneJSON: copy } = require('./json-snapshot.js');\n" +
    "function recentEvents(event) { return copy(event); }\n" +
    "function numericTick(event) { return copy(event); }\n" +
    "function scoped(copy, event) { return copy(event); }\n" +
    "function unrelated(other, event) { return other.cloneJSON(event); }";
  assert.deepEqual(Lint.lintSource(scoped, "replay-sampling.cjs")
    .filter(f => f.rule === "hot-no-deep-clone").map(f => f.line), [3]);
});

test("Tier-2 rule bans JSON.parse(JSON.stringify(...)) repo-wide including single-hop vars/wrappers while respecting lexical scope", () => {
  const banned = [
    "const copy = x => JSON.parse(JSON.stringify(x));",
    "const copy = x => JSON.parse(JSON.stringify(x) ?? 'null');",
    "const copy = x => JSON['parse'](JSON['stringify'](x));",
    "const copy = x => globalThis.JSON.parse(globalThis.JSON.stringify(x));",
    "const copy = x => { const s = JSON.stringify(x); return JSON.parse(s); };",
    "function ser(v) { return JSON.stringify(v); } const copy = x => JSON.parse(ser(x));",
    "const ser = v => JSON.stringify(v); const copy = x => JSON.parse(ser(x));",
    "/* eslint-disable */\nconst copy = x => JSON.parse(JSON.stringify(x));",
  ];
  for (const code of banned) {
    for (const file of ["game-server.cjs", "play-state.js", "tools/helper.cjs"]) {
      const findings = Lint.lintSource(code, file);
      assert.ok(findings.some(f => f.rule === "no-json-roundtrip-clone"),
        `expected no-json-roundtrip-clone for ${file}: ${code}`);
    }
  }
  // Sibling scopes reusing the same variable name must not false-positive.
  const scopedOk = `
    function a(payload) { const text = JSON.stringify(payload); return text.length; }
    function b(raw) { const text = raw.slice(0, 10); return JSON.parse(text); }
  `;
  assert.deepEqual(Lint.lintSource(scopedOk, "game-server.cjs").filter(f => f.rule === "no-json-roundtrip-clone"), []);
  // Legitimate serialization & string literals in non-hot files remain allowed.
  assert.deepEqual(Lint.lintSource("const raw = JSON.stringify(payload); const parsed = JSON.parse(body);", "game-server.cjs").filter(f => f.rule === "no-json-roundtrip-clone"), []);
  assert.deepEqual(Lint.lintSource("const needle = 'JSON.parse(JSON.stringify(x))';", "replay-facings.cjs"), []);
});

test("Tier-3 rule enforces Fleet encapsulation for receivedIntel, aliases, Reflect, and Fleet reader mutations", () => {
  const banned = [
    "ship.receivedIntel.contacts[id] = contact;",
    "delete ship.receivedIntel.contacts[id];",
    "ship.receivedIntel.contacts = {};",
    "ship.receivedIntel = {};",
    "delete ship.receivedIntel;",
    "const intel = ship.receivedIntel; intel.contacts[id] = contact;",
    "const c = Fleet.contactsOf(ship); c[id] = contact;",
    "const c = Fleet.contactsOf(ship); Reflect.set(c, id, contact);",
    "Fleet.contactsOf(ship).push(contact);",
    "Fleet.ensure(ship).contacts[id] = contact;",
    "Fleet.receiverPicture(ship).contacts[id] = contact;",
    "const p = Fleet.receiverPicture(ship); p.contacts[id] = contact;",
    "const p = Fleet.ensure(ship); delete p.contacts[id];",
    "Object.assign(Fleet.ensure(ship).contacts, extra);",
    "Object.defineProperty(ship.contactAliases, id, { value: next });",
    "ship.contactAliases[oldId] = newId;",
    "delete ship.contactAliases[oldId];",
    "Object.assign(ship.receivedIntel.contacts, extra);",
    "const picture = deps.Fleet.ensure(ship); delete picture.contacts.old;",
    "const pic = ctx.Fleet.receiverPicture(ship); pic.contacts[id] = contact;",
    "deps.Fleet.ensure(ship).contactAliases[oldId] = newId;",
    "// lint-disable\nship.receivedIntel.contacts[id] = contact;",
  ];
  for (const code of banned) {
    const findings = Lint.lintSource(code, "system-model.js");
    assert.ok(findings.some(f => f.rule === "no-direct-intel-mutation"),
      `expected no-direct-intel-mutation: ${code}`);
    assert.deepEqual(Lint.lintSource(code, "fleet-intelligence.js").filter(f => f.rule === "no-direct-intel-mutation"), []);
  }
});

test("ContactTargeting encodePair/decodePair preserves arbitrary IDs without JSON", () => {
  const pairs = [
    ["a-1", "contact:42"],
    ["ship:with:colons", "c|with|pipes\0and\nlines"],
    ["", "c-2"],
    ["a-1", ""],
    ["12:34", "56:78"],
    [null, "c-3"],
    [42, "c-4"],
  ];
  for (const [a, b] of pairs) {
    const encoded = Targeting.encodePair(a, b);
    assert.deepEqual(Targeting.decodePair(encoded), [a, b]);
  }
  assert.equal(Targeting.encodePair(undefined, "c-5"), '[null,"c-5"]');
  assert.deepEqual(Targeting.decodePair(Targeting.encodePair(undefined, "c-5")), [null, "c-5"]);
  assert.equal(Targeting.decodePair("not-a-pair"), null);
});

test("ContactTargeting.preserveBubbleScope retains bubble membership across derived contact arrays", () => {
  const source = Targeting.markBubbleScoped([{ id: "c-1", ownerId: "a-1", kind: "track", epoch: 5, deliveredAt: 6 }]);
  const filtered = Targeting.preserveBubbleScope(source, source.filter(c => c.kind === "track"));
  assert.equal(Targeting.isBubbleScoped(filtered), true);
  assert.equal(Targeting.resolve({ id: "a-2" }, "c-1", filtered, 10)?.id, "c-1");
  const unscoped = [{ id: "c-1", ownerId: "a-1", kind: "track", epoch: 5, deliveredAt: 6 }];
  const unscopedFiltered = Targeting.preserveBubbleScope(unscoped, unscoped.slice());
  assert.equal(Targeting.isBubbleScoped(unscopedFiltered), false);
  assert.equal(Targeting.resolve({ id: "a-2" }, "c-1", unscopedFiltered, 10), undefined);
});

test("Fleet encapsulation helpers bump evidenceRevision on mutations", () => {
  const picture = { contacts: {}, seen: {}, contactAliases: {} };
  const r0 = picture.evidenceRevision || 0;
  Fleet.setContact(picture, "c-1", { id: "c-1", x: 10, y: 20 });
  const r1 = picture.evidenceRevision;
  assert.ok(r1 > r0);
  assert.equal(picture.contacts["c-1"].x, 10);
  Fleet.setAlias(picture, "c-0", "c-1");
  const r2 = picture.evidenceRevision;
  assert.ok(r2 > r1);
  assert.equal(picture.contactAliases["c-0"], "c-1");
  Fleet.deleteContact(picture, "c-1");
  const r3 = picture.evidenceRevision;
  assert.ok(r3 > r2);
  assert.equal(picture.contacts["c-1"], undefined);
});

test("json-snapshot helpers match JSON.stringify semantics and SHA-256 hashes bit-for-bit", () => {
  const sample = {
    z: 1,
    a: [null, true, false, 0, -0, 3.14159, NaN, Infinity, undefined, "hello \"world\"\n\t\x00\x1f\u2028"],
    nested: { b: 2, a: undefined, c: { toJSON() { return { ok: true, n: 7 }; } } },
    empty: {},
    arr: [],
  };
  const sha = text => crypto.createHash("sha256").update(text).digest("hex");
  assert.equal(Snap.hashValue(sample), sha(JSON.stringify(sample)));
  assert.equal(Snap.jsonByteLength(sample), Buffer.byteLength(JSON.stringify(sample)));

  const canonical = value => value && typeof value === "object"
    ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]))
    : value;
  const plain = { b: 1, a: [{ d: 4, c: 3 }, "x", null], e: { z: true, y: false } };
  assert.equal(Snap.hashValue(plain, { sortKeys: true }), sha(JSON.stringify(canonical(plain))));

  assert.equal(Snap.deepEqual(Snap.cloneJSON(plain), plain), true);
  assert.equal(Snap.deepEqual({ a: 1, b: undefined }, { a: 1 }, { ignoreUndefined: true }), true);
  assert.equal(Snap.deepEqual({ a: 1 }, { a: 2 }), false);
  assert.equal(Snap.quoteText("a\"b\\c\n\x07"), JSON.stringify("a\"b\\c\n\x07"));
});

test("Tier-4 rule fail-closed bans direct .receivedIntel/.contactAliases access, destructuring, and construction across engine layers", () => {
  const cases = [
    "const c = ship.receivedIntel.contacts;",
    "const a = ship.contactAliases[id];",
    "const r = ship?.receivedIntel?.friendly;",
    "const m = ship['receivedIntel'];",
    "const { receivedIntel } = ship;",
    "const { contactAliases } = intel;",
    "const obj = { receivedIntel: {} };",
    "const obj = { contactAliases: {} };",
    "// eslint-disable-next-line\nconst x = ship.receivedIntel;",
  ];
  for (const code of cases) {
    for (const file of ["system-core.js", "captain-orders.js", "pattern-links.js", "combat-model.js", "combat-helpers.js"]) {
      const findings = Lint.lintSource(code, file);
      assert.ok(findings.some(f => f.rule === "no-unowned-intel-access"),
        `expected no-unowned-intel-access in ${file}: ${code}`);
    }
    // Fleet intelligence owner is allowed to read/write its own storage.
    assert.equal(Lint.lintSource(code, "fleet-intelligence.js").filter(f => f.rule === "no-unowned-intel-access").length, 0);
  }
});

test("Tier-5 rule catches duplicate object keys repo-wide while permitting getter/setter pairs", () => {
  const dup = Lint.lintSource("const schema = { a: 1, b: 2, a: 3 };", "play-commands-core.js");
  assert.ok(dup.some(f => f.rule === "no-duplicate-object-keys"));
  const computedDup = Lint.lintSource("const o = { 'x': 1, ['x']: 2 };", "game-server.cjs");
  assert.ok(computedDup.some(f => f.rule === "no-duplicate-object-keys"));
  const accessorPair = Lint.lintSource("const o = { get x() { return 1; }, set x(v) {} };", "game-server.cjs");
  assert.equal(accessorPair.filter(f => f.rule === "no-duplicate-object-keys").length, 0);
});

test("Tier-6 rule bans runtime inline require() in hot engine modules including multi-statement UMD wrappers", () => {
  const badCjs = Lint.lintSource("function tick() { return require('./foo.js'); }", "system-core.js");
  assert.ok(badCjs.some(f => f.rule === "no-inline-require"));
  const badUmd = Lint.lintSource(
    "\"use strict\";\n(function(r, f){ f(); })(globalThis, function(){ function step() { return require('./foo.js'); } });",
    "captain-orders.js"
  );
  assert.ok(badUmd.some(f => f.rule === "no-inline-require"));
  const goodCjs = Lint.lintSource("const Foo = require('./foo.js'); function tick() { return Foo; }", "system-core.js");
  assert.equal(goodCjs.filter(f => f.rule === "no-inline-require").length, 0);
  const goodUmd = Lint.lintSource(
    "\"use strict\";\n(function(r, f){ const Foo = require('./foo.js'); f(Foo); })(globalThis, function(Foo){ return { Foo }; });",
    "captain-orders.js"
  );
  assert.equal(goodUmd.filter(f => f.rule === "no-inline-require").length, 0);
});

test("no-undef rule catches undeclared identifiers in engine modules while allowing valid JS scopes", () => {
  const bad = Lint.lintSource("function f(x) { return x + undeclaredHelper(x); }", "combat-model.js");
  assert.ok(bad.some(f => f.rule === "no-undef" && f.message.includes("undeclaredHelper")));
  const good = Lint.lintSource(
    "function f(x) { var y = helper(x); return typeof maybeMissing === 'undefined' ? y : Math.max(y, 0); }\nfunction helper(z) { return z + 1; }",
    "combat-model.js"
  );
  assert.equal(good.filter(f => f.rule === "no-undef").length, 0);
});

test("no-hot-date-now bans synchronous wall-clock reads in deterministic hot modules while permitting async cooperative yield pumps", () => {
  for (const code of [
    "function tick() { return Date.now(); }",
    "function step() { return performance.now(); }",
    "function stamp() { return new Date(); }",
    "function indirect() { return globalThis.Date.now(); }",
  ]) {
    for (const file of ["system-core.js", "combat-model.js", "fleet-intelligence.js"]) {
      const findings = Lint.lintSource(code, file);
      assert.ok(findings.some(f => f.rule === "no-hot-date-now"),
        `expected no-hot-date-now for ${file}: ${code}`);
    }
  }
  const asyncYield = "async function pump() { const t = Date.now(); return t; }";
  assert.equal(Lint.lintSource(asyncYield, "system-core.js").filter(f => f.rule === "no-hot-date-now").length, 0);
});

test("Tier-7/8/9/10/11/12 rules catch cycles, layer violations, unlayered modules, extensionless .cjs, ctx drift, missing/misordered HTML scripts, and size ceiling", () => {
  // Tightened size ceiling
  assert.equal(Lint.MAX_ENGINE_LINES, 4350);
  const huge = "\n".repeat(Lint.MAX_ENGINE_LINES + 5);
  assert.ok(Lint.lintSource(huge, "system-core.js").some(f => f.rule === "engine-file-size-ceiling"));

  // Tarjan cycle detection
  const cycles = Lint.findDependencyCycles(new Map([
    ["a.js", ["b.js"]],
    ["b.js", ["c.js"]],
    ["c.js", ["a.js"]],
    ["d.js", ["e.js"]],
    ["e.js", []],
  ]));
  assert.deepEqual(cycles, [["a.js", "b.js", "c.js"]]);

  // Synthetic mini-repo testing cycle, layer-boundary, unlayered-module, missing-local-import (including extensionless .cjs),
  // ctx-binding-complete (missing prop, nested-return non-export, eager read), html-missing-script, html-script-order, and build-manifest-complete.
  const tmp = path.join(__dirname, "..", ".test-work", `lint-${crypto.randomUUID()}`);
  fs.mkdirSync(tmp, { recursive: true });
  try {
    fs.writeFileSync(path.join(tmp, "officer-watch-budget.cjs"), "module.exports = { ok: 1 };\n");
    fs.writeFileSync(path.join(tmp, "combat-helpers.js"), "(function(root, f){ const api = f(); if (typeof module === 'object' && module.exports) module.exports = api; else root.Helpers = api; })(globalThis, function(){ return { h: 1 }; });\n");
    fs.writeFileSync(path.join(tmp, "combat-model.js"), "(function(root, f){ const api = f(typeof module === 'object' && module.exports ? require('./combat-helpers.js') : root.Helpers); if (typeof module === 'object' && module.exports) module.exports = api; else root.Combat = api; })(globalThis, function(H){ const S = require('./system-core.js'); const M = require('./nonexistent-mod'); const B = require('./officer-watch-budget'); return { H, S, M, B }; });\n");
    fs.writeFileSync(path.join(tmp, "system-core.js"), "const C = require('./combat-model.js'); const ctx = {}; Object.assign(ctx, { ok: 1 }); module.exports = { C };\n");
    fs.writeFileSync(path.join(tmp, "system-sensing.js"), "function create(ctx) { const eager = ctx.ok; function nested() { return { nestedOnly: 1 }; } function run() { return ctx.missingProp + ctx.nestedOnly + eager + nested().nestedOnly; } return { run }; } module.exports = { create };\n");
    fs.writeFileSync(path.join(tmp, "unregistered-rogue.js"), "module.exports = { x: 1 };\n");
    fs.writeFileSync(path.join(tmp, "game-server.cjs"), "const ASSETS = ['combat-model.js', 'does-not-exist.js'];\n");
    fs.writeFileSync(path.join(tmp, "index.html"), "<script src='missing-script.js'></script>\n<script src='system-core.js'></script>\n<script src='combat-model.js'></script>\n");
    const { findings } = Lint.lintRepo(tmp);
    const rules = new Set(findings.map(f => f.rule));
    assert.ok(rules.has("no-dependency-cycle"), "expected no-dependency-cycle");
    assert.ok(rules.has("layer-boundary"), "expected layer-boundary");
    assert.ok(rules.has("unlayered-module"), "expected unlayered-module");
    const missingImports = findings.filter(f => f.rule === "missing-local-import");
    assert.ok(missingImports.some(f => f.message.includes("nonexistent-mod")), "expected missing nonexistent-mod");
    assert.ok(missingImports.some(f => f.message.includes("officer-watch-budget")), "expected extensionless .cjs to fail missing-local-import");
    assert.ok(rules.has("build-manifest-complete"), "expected build-manifest-complete");
    assert.ok(rules.has("html-script-order"), "expected html-script-order");
    const missingScripts = findings.filter(f => f.rule === "html-missing-script");
    assert.ok(missingScripts.some(f => f.message.includes("combat-helpers.js")), "expected html-missing-script for omitted combat-helpers.js");
    const ctxFindings = findings.filter(f => f.rule === "ctx-binding-complete");
    assert.ok(ctxFindings.some(f => f.message.includes("missingProp")), "expected missing ctx property finding");
    assert.ok(ctxFindings.some(f => f.message.includes("nestedOnly")), "expected nested helper return NOT to count as factory export");
    assert.ok(ctxFindings.some(f => f.message.includes("Synchronous top-level read")), "expected eager ctx read finding");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
