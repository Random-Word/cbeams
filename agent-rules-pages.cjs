"use strict";
const { page } = require("./officer-context.cjs");
const fields = {
  subtopic: { type: "string", maxLength: 64, description: "Choose a returned section; omitted selects overview." },
  path: { type: "array", items: { type: "string" }, maxItems: 16, description: "Exact nested path from a section's expand rows." },
  cursor: { type: "integer", minimum: 0, description: "Returned next cursor, default 0." },
};
function sections(rules) {
  return { ...(rules.text ? { [rules.topic || "overview"]: rules.text } : {}),
    ...Object.fromEntries(Object.entries(rules).filter(([key]) => !["topic", "text"].includes(key))) };
}
function textPage(text, cursor, budget) {
  let end = cursor;
  for (const sentence of text.slice(cursor).match(/.*?[.!?](?:\s+|$)|.+$/gs) || []) {
    if (Buffer.byteLength(text.slice(cursor, end + sentence.length)) > budget) break;
    end += sentence.length;
  }
  if (end === cursor) {
    for (const word of text.slice(cursor).match(/\S+\s*|\s+/g) || []) {
      if (end > cursor && Buffer.byteLength(text.slice(cursor, end + word.length)) > budget) break;
      end += word.length;
    }
  }
  return { kind: "string", value: text.slice(cursor, end), nextOffset: end < text.length ? end : null };
}
function read(rules, { topic = rules.topic, subtopic, path = [], cursor = 0 } = {}) {
  if (!subtopic && !path.length && !cursor && Buffer.byteLength(JSON.stringify(rules)) <= 3000) return rules;
  const available = sections(rules), names = Object.keys(available), selected = subtopic ||
    (Object.hasOwn(available, topic) ? topic : names[0]);
  if (!Object.hasOwn(available, selected)) throw Object.assign(new Error("Choose a listed rules subtopic."), {
    code: "INVALID_COMMAND", fields: { subtopic: selected, alternatives: names },
    correctiveCall: { tool: "get_rules", arguments: { topic } },
    recovery: "Read this topic's sections, then choose a subtopic." });
  const node = path.reduce((value, key) => value?.[key], available[selected]);
  const part = typeof node === "string" ? textPage(node, cursor, 1900) :
    page(available[selected], { path, offset: cursor, limit: 6 }, 1900);
  const following = names[names.indexOf(selected) + 1];
  const next = part.nextOffset !== null && part.nextOffset !== undefined ?
    { tool: "get_rules", arguments: { topic, subtopic: selected, ...(path.length ? { path } : {}), cursor: part.nextOffset } } :
    following && !path.length ? { tool: "get_rules", arguments: { topic, subtopic: following } } : null;
  return { topic, subtopic: selected, sections: names,
    ...(part.kind === "string" ? { text: part.value } : { data: part }),
    ...(part.kind === "object" || part.kind === "array" ? {
      access: { tool: "get_rules", arguments: { topic, subtopic: selected }, paging: "Add path from expand rows and cursor from nextOffset." } } : {}),
    next };
}
module.exports = { fields, read, sections };
