import { describe, it, expect } from "vitest";
import { checkFixedWindowRateLimit } from "@/records/lib/rate-limit/memory";

describe("checkFixedWindowRateLimit", () => {
  it("allows up to max requests in a window", () => {
    const key = `test-${Math.random()}`;
    const windowMs = 60_000;
    const max = 3;
    expect(checkFixedWindowRateLimit(key, max, windowMs)).toEqual({ ok: true });
    expect(checkFixedWindowRateLimit(key, max, windowMs)).toEqual({ ok: true });
    expect(checkFixedWindowRateLimit(key, max, windowMs)).toEqual({ ok: true });
    const blocked = checkFixedWindowRateLimit(key, max, windowMs);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.retryAfterSec).toBeGreaterThan(0);
    }
  });
});
