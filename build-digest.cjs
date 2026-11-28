"use strict";
const crypto = require("node:crypto");

const digest = (files, names) => crypto.createHash("sha256").update(
  names.map(name => `${name}\0${files[name]}\0`).join("")).digest("hex");

module.exports = { digest };
