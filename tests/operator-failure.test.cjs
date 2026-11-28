"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { projectError, createOperatorFailures } = require("../operator-failure.cjs");

test("operator exception projection retains source locations and first cause, never provider prose", () => {
  const secret = "private-provider-token";
  const cause = Object.assign(new Error(secret), { code: "CAPTAIN_REPLAY" });
  cause.stack = `Error: ${secret}\n    at rpc (${path.join(__dirname, "../officer-sdk.cjs")}:12:7)\n` +
    `    at external (/external/${secret}.js:44:8)`;
  const error = new TypeError("Cannot read properties of undefined (reading 'epoch')", { cause });
  error.stack = "TypeError: unsafe error header\n" +
    Array.from({ length: 20 }, (_, i) => `    at kernel (${path.join(__dirname, "../combat-model.js")}:${100 + i}:9)`).join("\n");
  Object.defineProperty(error, "operatorContext", { value: { token: secret } });
  const projected = projectError(error);
  assert.equal(projected.name, "TypeError");
  assert.equal(projected.field, "epoch");
  assert.equal(projected.stack.length, 8);
  assert.deepEqual(projected.stack[0], { file: "combat-model.js", line: 100, column: 9 });
  assert.equal(projected.cause.code, "CAPTAIN_REPLAY");
  assert.deepEqual(projected.cause.stack, [{ file: "officer-sdk.cjs", line: 12, column: 7 }]);
  assert.ok(!JSON.stringify(projected).includes(secret));
  assert.ok(Buffer.byteLength(JSON.stringify(projected)) < 8192);
});

test("operator failure status survives restart and a broken sink cannot reject recording", async t => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".operator-failure-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const id = crypto.randomUUID(), record = createOperatorFailures(dir), stderr = [], original = console.error;
  console.error = value => stderr.push(value);
  t.after(() => { console.error = original; });
  const error = Object.assign(new RangeError("untrusted provider prose"), { code: "SAVE_CAPACITY" });
  await record.record(id, { turn: 13, time: 3950 }, error);
  const resumed = await createOperatorFailures(dir).status(id);
  assert.equal(resumed.error.code, "SAVE_CAPACITY");
  assert.equal(resumed.error.name, "RangeError");
  assert.equal(resumed.turn, 13);
  assert.ok(!stderr.join("").includes(error.message));
  assert.equal((await fs.stat(path.join(dir, "operator-failures", id + ".json"))).mode & 0o777, 0o600);
  const blocked = path.join(dir, "not-a-directory");
  await fs.writeFile(blocked, "");
  const broken = createOperatorFailures(blocked);
  await broken.record(id, { turn: 14, time: 3963 }, error);
  assert.equal((await broken.status(id)).error.code, "SAVE_CAPACITY");
  assert.equal((await broken.status(id)).publicationError, "ENOTDIR");
  const opaque = {};
  Object.defineProperty(opaque, "stack", { get() { throw new Error("unreadable provider error"); } });
  await record.record(id, { turn: 15, time: 3976 }, opaque);
  assert.equal((await record.status(id)).error.code, "TRANSITION_FAILED");
});
