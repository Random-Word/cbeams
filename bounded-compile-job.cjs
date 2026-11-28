"use strict";

async function runBoundedJob(job, { prior, timeoutMs, timeout, cancelled }, invoke, accept) {
  const signal = job.stop.signal;
  let timer, abort;
  try {
    job.invocationPending = true;
    job.invocation = Promise.resolve().then(async () => {
      // An aborted job may report before its provider has drained.
      await prior?.catch(() => {});
      signal.throwIfAborted();
      return invoke(signal);
    }).finally(() => { job.invocationPending = false; });
    const result = await Promise.race([job.invocation, new Promise((_, reject) => {
      timer = setTimeout(() => { reject(timeout()); job.stop.abort(); }, timeoutMs);
      abort = () => reject(cancelled());
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    })]);
    return await accept(result);
  } finally {
    clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
  }
}

module.exports = { runBoundedJob };
