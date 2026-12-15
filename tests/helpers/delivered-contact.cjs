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
  Fleet.setContact(intel, contact.id, { deliveredAt: contact.epoch, ...structuredClone(contact) });
}

function removeContact(world, ownerId, id) {
  Fleet.deleteContact(picture(world, ownerId), id);
}

function replaceDeliveredContacts(world, side, contacts) {
  Fleet.settleBubbles(world);
  const receivers = new Map(world.ships.filter(ship => ship.side === side).map(ship => [ship.id, {
    intel: Fleet.ensure(ship), layer: ship.layer,
  }]));
  for (const intel of new Set(Array.from(receivers.values(), r => r.intel)))
    for (const id of Object.keys(intel.contacts)) Fleet.deleteContact(intel, id);
  for (const contact of contacts) {
    const receiver = receivers.get(contact.ownerId);
    if (receiver) Fleet.setContact(receiver.intel, contact.id, {
      layer: receiver.layer, deliveredAt: contact.epoch, ...structuredClone(contact),
    });
  }
  world.intel[side].contacts = contacts;
}

module.exports = { deliverContact, removeContact, replaceDeliveredContacts };
