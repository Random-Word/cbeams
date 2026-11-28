"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { fail } = require("./captain-transport.cjs");

function transientConversations({ id, version, create }) {
  const active = new Set();
  let closing = false;
  return Object.freeze({ id, version, persistent: false,
    async run(input, context) {
      if (closing) throw fail("CAPTAIN_ABORTED", "Conversation provider is closing; no new receiver invocation was started.");
      const directory = path.join(__dirname, ".test-work", `officer-${crypto.randomUUID()}`);
      const provider = create(directory);
      const entry = { provider };
      active.add(entry);
      entry.done = (async () => {
        try { return await provider.run(input, context); }
        finally {
          try { await provider.close(); }
          finally { await fs.rm(directory, { recursive: true, force: true }); active.delete(entry); }
        }
      })();
      return entry.done;
    },
    async close() {
      closing = true;
      const entries = [...active];
      const stopped = await Promise.allSettled(entries.map(entry => entry.provider.close()));
      await Promise.allSettled(entries.map(entry => entry.done));
      const failure = stopped.find(result => result.status === "rejected");
      if (failure) throw failure.reason;
    },
  });
}
function validateReceiver(receiverId) {
  if (receiverId !== undefined && (typeof receiverId !== "string" || !receiverId || Buffer.byteLength(receiverId) > 256))
    throw fail("CAPTAIN_CONFIGURATION", "Receiver identity must be a nonempty string of at most 256 UTF-8 bytes.");
}
function sameReceiver(saved, receiverId) {
  if (saved && saved.receiverId !== receiverId)
    throw fail("CAPTAIN_CONFIGURATION", "This persistent conversation belongs to a different receiver scope; use its original match/side/ship identity and a separate directory for another receiver.");
}
module.exports = { transientConversations, validateReceiver, sameReceiver };
