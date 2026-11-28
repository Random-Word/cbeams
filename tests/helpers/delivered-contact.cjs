"use strict";
const Fleet = require("../../fleet-intelligence.js");

function picture(world, ownerId) {
  Fleet.settleBubbles(world);
  const receiver = world.ships.find(ship => ship.id === ownerId);
  if (!receiver) throw new Error(`Unknown fixture receiver ${ownerId}`);
  return Fleet.ensure(receiver);
}

function deliverContact(world, contact) {
  const intel = picture(world, contact.ownerId);
  intel.contacts[contact.id] = { ...contact };
  Fleet.storeContact(intel, intel.contacts[contact.id]);
  intel.evidenceRevision = (intel.evidenceRevision || 0) + 1;
}

function removeContact(world, ownerId, id) {
  const intel = picture(world, ownerId);
  delete intel.contacts[id];
  intel.evidenceRevision = (intel.evidenceRevision || 0) + 1;
}

module.exports = { deliverContact, removeContact };
