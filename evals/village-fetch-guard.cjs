// Preloaded into the Village server a replay starts (NODE_OPTIONS --require).
// Village may only talk to the local comms front and itself; any other host
// is refused, so a stray key can't reach Stripe, email, or production.
"use strict";
const original = globalThis.fetch;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
globalThis.fetch = async function guardedFetch(input, init) {
  const url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url);
  if (!LOOPBACK.has(url.hostname)) {
    throw new TypeError(`fetch failed: ${url.host} is blocked in the eval harness`);
  }
  return original(input, init);
};
