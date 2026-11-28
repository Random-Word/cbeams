"use strict";
const S = require("../../system-model.js"), Combat = require("../../combat-model.js");
function fixture() {
  const sources = Array.from({ length: 64 }, (_, epoch) => Combat.freezeJSON({ epoch, deliveredAt: epoch + 1 }));
  const views = sources.map(measurement => new WeakRef(S.contactClock({ measurement }, 100).measurement));
  return { sources, views };
}
(async () => {
  const retained = fixture();
  for (let i = 0; i < 4; i++) {
    await new Promise(resolve => setImmediate(resolve));
    global.gc();
  }
  console.log(JSON.stringify({ retainedSources: retained.sources.length,
    collectedDerivedViews: retained.views.filter(ref => !ref.deref()).length }));
})().catch(error => { console.error(error); process.exitCode = 1; });
