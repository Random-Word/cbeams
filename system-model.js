"use strict";
const SystemCore = require("./system-core.js");
const Captains = require("./captain-model.js");
const CaptainOrders = require("./captain-orders.js");
const Reactions = require("./captain-reactions.js");
const MutualAid = require("./captain-mutual-aid-core.cjs");
const PlayStateCore = require("./play-state-core.js");
const Skirmish = require("./skirmish-scenario.js");
const StrikePlans = require("./pattern-strike.js");
const Squadrons = require("./squadron-engine.js").create(require("./captain-doctrine.cjs"));
const Topology = require("./module-topology.js");

const hostHooks = { system: null, captains: Captains };
const wiredPlayState = PlayStateCore.createPlayState(hostHooks);
const systemApi = SystemCore.createSystemCore({
  Captains,
  CaptainOrders,
  Reactions,
  MutualAid,
  PlayState: wiredPlayState,
  Skirmish,
  StrikePlans,
  Squadrons,
});
hostHooks.system = systemApi;
SystemCore.bindSystem(systemApi);
PlayStateCore.bindWiredPlayState(wiredPlayState);
Topology.bindDefaultHooks(systemApi.topologyHooks);

module.exports = systemApi;
