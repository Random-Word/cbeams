"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { fork } = require("node:child_process");

async function verifyReplay({ logDir, id, heapMb = 4096 }) {
  if (!require("./replay-service.cjs").validMatch(id) || !Number.isSafeInteger(heapMb) || heapMb < 1)
    throw new TypeError("Verification requires a match UUID and a positive heap size.");
  try { await fs.access(path.join(logDir, "matches", id + ".json")); }
  catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error("No ordinary match archive exists for this ID; removed adaptive-v1 research archives have no verifier.");
  }
  const dir = path.resolve(".test-work", "replay-verification-" + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const started = Date.now();
  try {
    return await new Promise((resolve, reject) => {
      const data = { logDir: path.resolve(logDir), id, dir, verifyOnly: true };
      const worker = fork(path.join(__dirname, "replay-worker.cjs"), [], {
        execArgv: [`--max-old-space-size=${heapMb}`], stdio: ["ignore", "ignore", "ignore", "ipc"],
      });
      let result, failure;
      worker.on("message", message => {
        if (message.status === "error") {
          if (message.code === "REPLAY_DETERMINISM_MISMATCH")
            result = { status: "verification", matchId: id, verified: false, code: message.code };
          else failure = new Error(message.error);
        }
        if (message.status === "verification") result = message;
        if (message.status === "ready") result = { status: "verification", matchId: id,
          verified: message.index.verified, canonicalHash: message.index.canonicalHash,
          coreHash: message.index.coreHash, sourceHash: message.index.sourceHash };
      });
      worker.on("error", error => { failure = error; });
      worker.once("close", code => {
        if (failure || code || !result) reject(failure || new Error("Verification worker stopped without a result."));
        else resolve({ ...result, generationMs: Date.now() - started });
      });
      worker.send(data);
    });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}
module.exports = { verifyReplay };
if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2), values = {};
    if (args.length === 1 && args[0] === "--help") {
      console.log("Manual, expensive end-to-end determinism check; never gates replay display or changes archives/caches.\nnode replay-verify.cjs --log-dir DIR --match UUID [--heap-mb 4096]\nScratch is local .test-work/. Exit 0: exact match; 1: mismatch; 2: unavailable/error.");
      return;
    }
    for (let i = 0; i < args.length; i += 2) {
      if (!["--log-dir", "--match", "--heap-mb"].includes(args[i]) || !args[i + 1])
        throw new TypeError("Invalid verification arguments; use --help.");
      values[args[i]] = args[i + 1];
    }
    if (!values["--log-dir"]) throw new TypeError("--log-dir is required.");
    const result = await verifyReplay({ logDir: values["--log-dir"], id: values["--match"],
      heapMb: Number(values["--heap-mb"] || 4096) });
    console.log(JSON.stringify(result));
    if (!result.verified) process.exitCode = 1;
  })().catch(error => {
    console.error(JSON.stringify({ status: "unavailable", error: error.message }));
    process.exitCode = 2;
  });
}
