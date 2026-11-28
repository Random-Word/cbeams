"use strict";
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

module.exports = function boundedNativeCase(file, name) {
  const marker = `${file}:${name}`;
  if (process.env.CBEAMS_BOUNDED_NATIVE_CASE === marker) return false;
  // A native same-epoch loop can starve the test process's own timeout.
  const pattern = `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
  const env = { ...process.env, CBEAMS_BOUNDED_NATIVE_CASE: marker };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--test", "--test-isolation=none",
    "--test-name-pattern", pattern, file], {
    env,
    encoding: "utf8", timeout: 30000, killSignal: "SIGKILL", maxBuffer: 2 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return true;
};
