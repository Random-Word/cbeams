"use strict";
const Commands = require("./play-commands.js");
const object = (properties, required = Object.keys(properties)) =>
  ({ type: "object", properties, required, additionalProperties: false });
const text = description => ({ type: "string", minLength: 1, description });
function inputSchema(guide) {
  const evidence = object({ claim: text("Your causal explanation; unknown/not experienced is valid."),
    evidence: text("Own evidence, action or error; never hidden truth."),
    confidence: { type: "string", enum: ["low", "medium", "high", "unknown"] } });
  const properties = {
    ...Object.fromEntries(["protocol", "matchId", "side", "closeoutHash", "author"].map(key => [key, { const: guide[key] }])),
    strategicIntent: text(guide.strategicIntent),
    ...Object.fromEntries(["beliefs", "wentRight", "wentWrong", "likedMechanics", "painPoints"].map(key =>
      [key, { type: "array", minItems: 1, description: guide[key][0].claim, items: evidence }])),
    balanceHypotheses: { type: "array", minItems: 1, description: guide.balanceHypotheses[0].claim,
      items: object({ ...evidence.properties, attribution: { type: "string", enum: ["balance", "player_error", "mixed", "unknown"] } }) },
    improvements: { type: "array", minItems: 3, maxItems: 3,
      items: object({ priority: { type: "integer", minimum: 1, maximum: 3 },
        change: text("Improvement"), why: text("Causal explanation"), evidence: text("Own evidence or unknown") }) },
    doDifferently: text(guide.doDifferently),
    ...(guide.notebook ? { notebook: { ...text(guide.notebook), maxLength: 8000 } } : {}),
  };
  const reflection = object(properties, Object.keys(properties).filter(key => key !== "notebook"));
  const notebookEdit = { type: "object", oneOf: [
    object({ append: { type: "string", minLength: 1, maxLength: 8000 } }),
    object({ replace: object({ find: { type: "string", minLength: 1, maxLength: 8000 },
      text: { type: "string", maxLength: 8000 } }) }),
  ] };
  return Commands.wireSchema({ ...object({ reflection,
    ...(guide.notebook ? { notebookEdit } : {}) }, ["reflection"]),
    ...(guide.notebook ? { anyOf: [{ properties: { reflection: { required: ["notebook"] } } },
      { required: ["notebookEdit"] }] } : {}) });
}
module.exports = { inputSchema };
