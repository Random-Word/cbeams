"use strict";
const Core = require("./captain-mutual-aid-core.cjs");
const System = require("./system-model.js");

const forecast = (packet, report, config, systemApi = System) =>
  Core.forecast(packet, report, config, systemApi);

module.exports = { ...Core, forecast };
