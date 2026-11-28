"use strict";
const { transport, fail } = require("./captain-transport.cjs");
const { ModelContext } = require("./officer-context.cjs");
const stateInstructions = "Receiver-local evidence only. Contacts prioritize offered targets, fresh evidence, then distance. Delivered precision/uncertainty stays exact; public bodies are rounded. sameAs references apply overrides/removals to the named subtree. Omitted evidence is unknown. Generated choice IDs use the question's verb templates.";
const decisionLimits = Object.freeze({ windowTokens: 32768, inputTokens: 32767, outputTokens: 1,
  totalInputTokens: 64000, framingTokens: 8192, source: "Decision1 deployment validation: 32768 per question / 64000 total, 2026-10-13" });
function wireQuestions(questions) {
  if (!questions || !Object.keys(questions).length) throw fail("CAPTAIN_CONFIGURATION", "At least one choice question is required.");
  const wire = {}, forced = {};
  for (const [id, q] of Object.entries(questions)) {
    const keys = Object.keys(q?.options || {});
    if (!keys.length || keys.length > 255 || typeof q.instructions !== "string")
      throw fail("CAPTAIN_CONFIGURATION", "Choice questions require instructions and 1-255 options; forced single choices are resolved locally.");
    if (keys.length === 1) forced[id] = { choice: keys[0] };
    else wire[id] = { type: "choice", instructions: q.instructions, criteria: q.options };
  }
  return { wire, forced };
}

// Provider contract: choose({state, questions}, {signal}) -> answers by question ID.
// Questions contain instructions and a finite map of option IDs to descriptions.
function decision1(options) {
  const send = transport(options);
  const context = new ModelContext(options.model, options.limits || decisionLimits);
  const requests = (state, wire) => Object.keys(wire).length ? [{ instructions: stateInstructions, state, questions: wire, model: options.model }] : [];
  return Object.freeze({ id: `decision1:${options.model}`, version: "4", context,
    prepare({ states, questions }) {
      const { wire } = wireQuestions(questions);
      try { return context.fit(states, state => requests(state, wire), { preferredFraction: .5 }); }
      catch (error) { error.provider = "decision1"; throw error; }
    },
    async choose({ state, questions }, { signal }) {
      const { wire, forced: answers } = wireQuestions(questions);
      if (!Object.keys(wire).length) return answers;
      let result;
      try {
        context.assertRequests(requests(state, wire));
        result = await send({ instructions: stateInstructions, state, questions: wire }, signal);
      }
      catch (error) { error.provider = "decision1"; throw error; }
      for (const [id, q] of Object.entries(questions).filter(([id]) => Object.hasOwn(wire, id))) {
        const answer = result?.answers?.[id];
        if (answer?.type !== "choice" || !Object.hasOwn(q.options, answer.choice))
          throw fail("CAPTAIN_RESPONSE", "Decision provider returned an invalid or missing choice.");
        answers[id] = { choice: answer.choice };
      }
      return answers;
    },
  });
}
module.exports = { decision1, decisionLimits };
