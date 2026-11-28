"use strict";
const firstPartyDeciders = new WeakMap();
const watchInstalled = program => !!program.watch && program.mode !== "hold";
const watchAbsentCapabilities = decide => firstPartyDeciders.get(decide);
const registerFirstPartyDecider = (decide, capabilities) => {
  firstPartyDeciders.set(decide, capabilities);
};
module.exports = { watchInstalled, watchAbsentCapabilities, registerFirstPartyDecider };
