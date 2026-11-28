"use strict";
const fail = (code, message) => Object.assign(new Error(message), { code });
function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(fail("CAPTAIN_ABORTED", "Intelligence operation aborted.")); return; }
    const aborted = () => { clearTimeout(timer); reject(fail("CAPTAIN_ABORTED", "Intelligence operation aborted.")); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", aborted); resolve(); }, ms);
    signal?.addEventListener("abort", aborted, { once: true });
  });
}
function requestLimiter({ requestsPerMinute = 60, now = () => performance.now() } = {}) {
  if (!Number.isFinite(requestsPerMinute) || requestsPerMinute <= 0) throw fail("CAPTAIN_CONFIGURATION", "requestsPerMinute must be positive.");
  let tail = Promise.resolve(), next = 0;
  return {
    acquire(signal) {
      const acquired = tail.then(async () => {
        await wait(Math.max(0, next - now()), signal);
        if (signal?.aborted) throw fail("CAPTAIN_ABORTED", "Intelligence operation aborted.");
        next = now() + 60000 / requestsPerMinute;
      });
      tail = acquired.then(() => {}, () => {});
      return acquired;
    },
  };
}
function transport({ endpoint, model, headers, fetch: request = global.fetch, limiter = requestLimiter() }) {
  let url;
  try { url = new URL(endpoint); } catch { throw fail("CAPTAIN_CONFIGURATION", "A valid intelligence endpoint is required."); }
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) ||
      typeof model !== "string" || !model || typeof headers !== "function")
    throw fail("CAPTAIN_CONFIGURATION", "Use an HTTPS endpoint, deployment name and server-only authentication callback; localhost HTTP is permitted for tests.");
  return async (body, signal) => {
    await limiter.acquire(signal);
    if (signal?.aborted) throw fail("CAPTAIN_ABORTED", "Intelligence operation aborted.");
    let authentication;
    try { authentication = await headers({ signal }); }
    catch { throw fail("CAPTAIN_AUTHENTICATION", "Intelligence authentication failed; credentials and provider details are not logged."); }
    if (signal?.aborted) throw fail("CAPTAIN_ABORTED", "Intelligence operation aborted.");
    let response;
    try {
      response = await request(url.href, { method: "POST", redirect: "error", signal,
        headers: { ...authentication, "Content-Type": "application/json" }, body: JSON.stringify({ ...body, model }) });
    } catch {
      throw fail(signal?.aborted ? "CAPTAIN_ABORTED" : "CAPTAIN_TRANSPORT", "Intelligence transport failed; no response details or credentials are logged.");
    }
    if (!response.ok) throw Object.assign(
      fail(response.status === 429 ? "CAPTAIN_RATE_LIMIT" : "CAPTAIN_HTTP", `Intelligence endpoint returned HTTP ${response.status}; no automatic retry.`),
      { httpStatus: response.status });
    try { return await response.json(); }
    catch { throw fail("CAPTAIN_RESPONSE", "Intelligence endpoint did not return JSON."); }
  };
}
module.exports = { fail, wait, requestLimiter, transport };
