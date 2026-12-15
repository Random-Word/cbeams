"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { wordErrorRate, verify, maxWER } = require("../tools/verify-adjutant-audio-stt.cjs");
const { AUDIO_CLIPS, MILESTONES } = require("../tutorial-scenario.js");
const { clips } = require("../audio/adjutant/manifest.json");

test("the narration drift check ignores spelling variants but rejects the old End Turn narration", () => {
  assert.equal(wordErrorRate("Captains' post-match cross-fix: 100 km, top-right, in-turn.",
    "Captain's post match cross fix: one hundred km, top right, in turn."), 0);
  const { caption } = MILESTONES.find(step => step.id === "brief-seal");
  const old = "Before sealing your first window, review your captains' standing programs and directives so they can react in-turn. Then seal orders.";
  assert.ok(wordErrorRate(caption, old) > maxWER);
});

test("every Adjutant clip has passing speech verification for its current text and audio", async () => {
  for (const { clipId, caption } of AUDIO_CLIPS)
    assert.equal(clips[clipId]?.text, caption, `${clipId} must speak the published caption`);
  for (const { id, pass, text, transcript, wer } of await verify())
    assert.ok(pass, `${id}: ${wer.toFixed(3)} WER, maximum ${maxWER}\nExpected: ${text}\nHeard: ${transcript}`);
});
