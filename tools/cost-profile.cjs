"use strict";
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..");
function summarize(profile) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node])), sites = new Map();
  let totalUs = 0, marshallingUs = 0;
  for (let i = 0; i < (profile.samples || []).length; i++) {
    const node = nodes.get(profile.samples[i]), frame = node?.callFrame;
    if (!frame) continue;
    const us = profile.timeDeltas[i], file = String(frame.url).replace(/^file:\/\//, "");
    const site = { function: frame.functionName || "(anonymous)",
      file: file.startsWith(ROOT + path.sep) ? path.relative(ROOT, file) : file,
      line: frame.lineNumber + 1 };
    const key = JSON.stringify(site), row = sites.get(key) || { ...site, selfUs: 0 };
    row.selfUs += us; sites.set(key, row); totalUs += us;
    if (/^(copy|clone|cloneJSON|cloneJSONAsync|cloneJSONWork|copyPublication|structuredClone|serialize|deserialize|stringify|parse|immutable|immutableRecord|retainTrace|freeze|deepFreeze|hash|hashJSON|policyHash)$/.test(frame.functionName) ||
        /(?:JSON\.|JSONStringify|JSONParse|ValueSerializer|StructuredClone)/i.test(frame.functionName))
      marshallingUs += us;
  }
  return { totalSampledResidenceMs: totalUs / 1000, marshallingSelfMs: marshallingUs / 1000,
    marshallingShare: totalUs ? marshallingUs / totalUs : null,
    scope: "Main-isolate sample-weighted self residence, including idle/GC; not process CPU. Copy/clone/JSON/structuredClone/serialization, freeze and hash helpers; native work may charge its JS caller.",
    top15: [...sites.values()].sort((a, b) => b.selfUs - a.selfUs).slice(0, 15)
      .map(row => ({ ...row, selfMs: row.selfUs / 1000, share: row.selfUs / totalUs })) };
}
module.exports = { summarize };
