"use strict";

function words(text) {
  const normalized = text.toLowerCase().replace(/[’']/gu, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\b(?:(?:a|one)\s+hundred|100)\b/gu, "100")
    .replace(/\bkilomet(?:er|re)s?\b/gu, "km");
  return normalized.match(/\S+/gu) ?? [];
}

function wordErrorRate(text, transcript) {
  const expected = words(text), actual = words(transcript);
  let row = Array.from({ length: actual.length + 1 }, (_, i) => i);
  for (const [i, word] of expected.entries()) {
    const next = [i + 1];
    for (const [j, heard] of actual.entries())
      next.push(Math.min(row[j + 1] + 1, next[j] + 1, row[j] + Number(word !== heard)));
    row = next;
  }
  return row[actual.length] / Math.max(1, expected.length);
}

module.exports = { wordErrorRate };
