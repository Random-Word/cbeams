"use strict";

const CHAT_BODY_LIMIT = 768 * 1024;
const MATCH_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const bearer = header => typeof header === "string" && /^Bearer ([!-~]{1,512})$/i.exec(header)?.[1];
const loopback = address => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);

async function readBody(req, limit = 16 * 1024) {
  const tooLarge = () => fail(413, "ADJUTANT_BODY_LIMIT", "Adjutant request exceeds its size limit.");
  if (Number(req.headers["content-length"]) > limit) { req.resume(); throw tooLarge(); }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) { req.resume(); throw tooLarge(); }
    chunks.push(chunk);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw fail(400, "ADJUTANT_JSON", "Expected a JSON object.");
  return body;
}

module.exports = { CHAT_BODY_LIMIT, MATCH_ID, fail, bearer, loopback, readBody };
