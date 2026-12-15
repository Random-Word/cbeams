"use strict";

const CHAT_BODY_LIMIT = 768 * 1024;
const MATCH_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const bearer = header => typeof header === "string" && /^Bearer ([!-~]{1,512})$/i.exec(header)?.[1];
const loopback = address => ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(address);
const wantsEventStream = req => /\btext\/event-stream\b/i.test(String(req.headers.accept || ""));

function disconnectSignal(res) {
  const controller = new AbortController();
  if (res.destroyed) controller.abort();
  else res.once("close", () => { if (!res.writableFinished) controller.abort(); });
  return controller.signal;
}

function messageText(message) {
  if (typeof message !== "string" || !message.trim() || message.length > 4000)
    throw fail(400, "ADJUTANT_MESSAGE", "Provide a message of 1–4000 characters.");
  return message.trim();
}

async function streamChat(res, service, input, signal) {
  if (signal.aborted || res.destroyed) return;
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive", "X-Accel-Buffering": "no", "X-Content-Type-Options": "nosniff",
  });
  res.flushHeaders?.();
  const write = data => { if (!res.writableEnded && !res.destroyed) res.write(data); };
  const writeEvent = (type, payload) => write(`event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`);
  const timer = setInterval(() => write(": ping\n\n"), 15000);
  const closed = () => {
    clearInterval(timer);
    if (!res.writableFinished) Promise.resolve().then(() =>
      service.interrupt?.({ matchId: input.matchId, side: input.side, scope: input.scope, signal })).catch(() => {});
  };
  res.once("close", closed);
  try {
    writeEvent("done", await service.chat({ ...input, signal, onEvent: event => writeEvent(event.type, event) }));
  } catch (error) {
    writeEvent("error", { code: error.code || "ADJUTANT_ERROR", error: error.message || "Adjutant could not answer." });
  } finally {
    clearInterval(timer);
    res.removeListener("close", closed);
    if (!res.destroyed && !res.writableEnded) res.end();
  }
}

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

module.exports = { CHAT_BODY_LIMIT, MATCH_ID, fail, bearer, loopback, readBody, messageText, wantsEventStream, streamChat, disconnectSignal };
