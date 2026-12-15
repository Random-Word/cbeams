"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), { fork } = require("node:child_process");
const { atomicJSON } = require("./durable-store.cjs");
async function start({ dir, logDir, port = 0, heapMB = 12288,
  officers = process.env.CBEAMS_OFFICERS, decisionAuthRoot = process.env.CBEAMS_DECISION_AUTH_ROOT,
  requireCaptainOrders = false, patternWorkshop = false, disableDefaultCaptains = false, launch = fork }) {
  if (!Number.isSafeInteger(heapMB) || heapMB < 1)
    throw Object.assign(new Error("heapMB must be a positive integer."), { code: "SKIRMISH_CONFIGURATION" });
  const officerConfiguration = require("./skirmish-officers.cjs").configuration({ officers, decisionAuthRoot });
  const env = { ...process.env };
  if (officerConfiguration) env.CBEAMS_OFFICERS = officers;
  if (decisionAuthRoot) env.CBEAMS_DECISION_AUTH_ROOT = path.resolve(decisionAuthRoot);
  const output = await fs.open(path.join(dir, "host.log"), "a", 0o600);
  let child;
  try {
    child = launch(path.join(__dirname, "skirmish-host.cjs"), [], {
      cwd: __dirname, env, execArgv: [`--max-old-space-size=${heapMB}`], stdio: ["ignore", output.fd, output.fd, "ipc"] });
  } catch (error) { await output.close(); throw error; }
  let failure = null, closing = false, exited = false;
  const done = new Promise(resolve => {
    const finish = async (code, signal, errorCode) => {
      if (exited) return;
      exited = true;
      if (!closing || code !== 0 || signal || errorCode) {
        failure = { code: "SKIRMISH_HOST_EXIT", exitCode: code ?? null, signal: signal ?? null,
          ...(errorCode ? { cause: errorCode } : {}), at: Date.now() };
        try { await atomicJSON(path.join(dir, "host-failure.json"), failure); }
        catch { /* The in-memory failure still stops gameplay if status storage failed. */ }
      }
      try { await output.close(); } finally { resolve(); }
    };
    child.once("error", error => finish(null, null, error.code));
    child.once("exit", (code, signal) => finish(code, signal));
  });
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("Host startup timed out."),
      { code: "SKIRMISH_HOST_START_TIMEOUT" })), 60000);
    child.on("message", message => {
      if (message?.action === "ready") { clearTimeout(timer); resolve(message); }
      if (message?.action === "failed") {
        clearTimeout(timer); reject(Object.assign(new Error("Host startup failed."), { code: message.code }));
      }
    });
    done.then(() => {
      clearTimeout(timer);
      reject(Object.assign(new Error("Host exited before readiness."), { code: "SKIRMISH_HOST_EXIT" }));
    });
  });
  async function close() {
    if (exited) return done;
    closing = true;
    if (child.connected) child.send({ action: "close" }, () => {});
    // The host's own graceful close has the same five-minute drain allowance.
    const timer = setTimeout(() => { if (!exited) child.kill("SIGTERM"); }, 310000);
    const killTimer = setTimeout(() => { if (!exited) child.kill("SIGKILL"); }, 315000);
    try { await done; } finally { clearTimeout(timer); clearTimeout(killTimer); }
  }
  try {
    child.send({ action: "start", dir, logDir, port, ...(requireCaptainOrders ? { requireCaptainOrders: true } : {}),
      ...(patternWorkshop ? { patternWorkshop: true } : {}),
      ...(disableDefaultCaptains ? { options: { disableDefaultCaptains: true } } : {}) });
    const address = await ready;
    return { url: `http://127.0.0.1:${address.port}`, pid: child.pid, officers: address.officers, failure: () => failure, close };
  } catch (error) {
    if (!exited) child.kill("SIGTERM");
    const timer = setTimeout(() => { if (!exited) child.kill("SIGKILL"); }, 5000);
    try { await done; } finally { clearTimeout(timer); }
    throw error;
  }
}
module.exports = { start };
