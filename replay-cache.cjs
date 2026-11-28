"use strict";
const crypto = require("node:crypto");
const FORMAT = 18;
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const ordinaryKey = (headHash, buildId, stateHash) => sha(`${FORMAT}\0${headHash}\0${buildId}\0${stateHash}`);
module.exports = { FORMAT, ordinaryKey };
