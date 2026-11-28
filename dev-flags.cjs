"use strict";
const devFlags = { checks: false, proof: false, replay: false, metrics: false, experiment: false };
function setDevFlags(partial = {}) {
  for (const key of Object.keys(devFlags)) if (Object.hasOwn(partial, key)) devFlags[key] = !!partial[key];
}
module.exports = { devFlags, setDevFlags };
