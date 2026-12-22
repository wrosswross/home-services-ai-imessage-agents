import { AsyncLocalStorage } from "node:async_hooks";

import type { Ctx } from "./resolver";

// Single storage instance for the entire process. Every inbound request
// creates its own async context via ctxStore.run(ctx, fn).
const ctxStorage = new AsyncLocalStorage<Ctx>();

export const ctxStore = {
  run<R>(ctx: Ctx, fn: () => R): R {
    return ctxStorage.run(ctx, fn);
  },
  get(): Ctx | undefined {
    return ctxStorage.getStore();
  },
};

/**
 * Returns the current `Ctx` or throws if called outside a `ctxStore.run()`.
 *
 * Every tool implementation MUST call this to obtain its context. The error
 * message is intentionally verbose so it surfaces clearly in logs.
 */
export function requireCtx(): Ctx {
  const ctx = ctxStorage.getStore();
  if (!ctx) {
    throw new Error(
      "No context available. Tool implementations MUST run inside ctxStore.run(). " +
        "This is a safety invariant. See docs/architecture.md.",
    );
  }
  return ctx;
}
