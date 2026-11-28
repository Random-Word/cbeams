"use strict";
const { spawn } = require("node:child_process"), path = require("node:path");
const [input, id, output] = process.argv.slice(2), deadline = Date.now() + 45 * 60 * 1000;
async function run(script, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=8192", "--expose-gc", path.join(__dirname, script), ...args],
      { stdio: "inherit", env: { ...process.env, CBEAMS_PROFILE_DEADLINE: String(deadline) } });
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error("Shared45-minute diagnostic wall budget exhausted; no extension."));
    }, Math.max(1, deadline - Date.now()));
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(new Error(`Diagnostic stopped (${signal || code}); no automatic retry.`));
    });
  });
}
(async () => {
  await run("late-world-diagnostic.cjs", [input, id, output]);
  await run("late-world-cache-check.cjs", [output]);
})().catch(error => { console.error(error); process.exitCode = 1; });
