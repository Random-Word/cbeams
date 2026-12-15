"use strict";

async function* events(response) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of response.body) {
    pending += decoder.decode(chunk, { stream: true });
    for (let split; (split = /\r?\n\r?\n/.exec(pending));) {
      const frame = pending.slice(0, split.index);
      pending = pending.slice(split.index + split[0].length);
      const type = /^event: (.+)$/m.exec(frame)?.[1];
      if (type) yield { type, data: JSON.parse(/^data: (.+)$/m.exec(frame)[1]) };
    }
  }
}

module.exports = { events };
