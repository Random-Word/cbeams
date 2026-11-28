"use strict";
const { orderCoverage } = require("../../play-commands.js");

// Keep physical fixture subjects unchanged while explicitly acknowledging the rest of their fleet.
function continueUnchanged(observation, command) {
  return { ...command, continue: [...(command.continue || []),
    ...orderCoverage(observation.own, command).unaddressed.map(ship => ship.shipId)] };
}
function explicitOrders(request) {
  return async (side, action, body) => {
    if (body?.command && ["orders", "validate"].includes(action))
      body = { ...body, command: continueUnchanged(await request(side), body.command) };
    return request(side, action, body);
  };
}
module.exports = { continueUnchanged, explicitOrders };
