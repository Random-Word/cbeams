"use strict";
const { engage } = require("./tactics-lab-scenario.cjs");
process.on("message", async job => {
  try {
    const result = await engage(job.config, job.seed);
    process.send({ index: job.index, result });
  } catch (error) {
    process.send({ index: job.index, error: {
      code: /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "TACTICS_EXECUTION",
      message: String(error.message).slice(0, 500),
      ...(error.field ? { field: error.field } : {}),
      ...(error.issues ? { issues: error.issues.slice(0, 4).map(({ code, path, message }) =>
        ({ code, path, message: String(message).slice(0, 200) })) } : {}) } });
  }
});
process.once("disconnect", () => process.exit());
