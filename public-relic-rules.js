"use strict";
const Casualties = require("./relic-casualties.js");
const EndConditions = require("./end-conditions.js");

function adjudicate(world, costs, at = world.time, context = {}) {
  return EndConditions.adjudicate(world, costs, at, context);
}

module.exports = { ...Casualties, adjudicate };
