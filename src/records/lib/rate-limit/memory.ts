type WindowEntry = { count: number; windowStart: number };

const store = new Map<string, WindowEntry>();

function pruneStale(windowMs: number) {
  const now = Date.now();
  const staleBefore = now - windowMs * 2;
  for (const [k, v] of store) {
    if (v.windowStart < staleBefore) store.delete(k);
  }
}

export function checkFixedWindowRateLimit(
  key: string,
  max: number,
  windowMs: number,
): { ok: true } | { ok: false; retryAfterSec: number } {
  pruneStale(windowMs);
  const now = Date.now();
  const entry = store.get(key);

  if (!entry || now - entry.windowStart >= windowMs) {
    store.set(key, { count: 1, windowStart: now });
    return { ok: true };
  }

  if (entry.count >= max) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.windowStart + windowMs - now) / 1000));
    return { ok: false, retryAfterSec };
  }

  entry.count += 1;
  return { ok: true };
}
