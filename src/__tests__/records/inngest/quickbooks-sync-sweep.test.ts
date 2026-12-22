import { describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  findMany: vi.fn(async () => [{ id: "conn1" }]),
  handlers: new Map<string, (ctx: unknown) => Promise<unknown>>(),
}));

vi.mock("@/records/inngest/client", () => ({
  inngest: {
    createFunction: vi.fn((config: { id: string }, _trigger: unknown, handler: never) => {
      h.handlers.set(config.id, handler);
      return {};
    }),
  },
}));
vi.mock("@/records/lib/prisma", () => ({ prisma: { quickBooksConnection: { findMany: h.findMany } } }));
vi.mock("@/records/lib/quickbooks/api", () => ({ QboThrottledError: class extends Error {} }));
vi.mock("@/records/lib/quickbooks/different-company", () => ({
  clearStalePendingGrants: vi.fn(async () => 0),
}));
vi.mock("@/records/lib/quickbooks/queue", () => ({ QUICKBOOKS_SYNC_EVENT: "quickbooks/sync" }));
vi.mock("@/records/lib/quickbooks/run-sync", () => ({ runQuickBooksSync: vi.fn() }));
vi.mock("@/records/lib/quickbooks/sync-events", () => ({ pruneSyncEvents: vi.fn(async () => 0) }));
vi.mock("@/records/lib/server/observability", () => ({ captureException: vi.fn() }));

import "@/records/inngest/functions/quickbooks-sync";

describe("QuickBooks hourly sweep", () => {
  it("nudges only connections whose Village account is still active", async () => {
    const step = {
      run: (_name: string, fn: () => unknown) => fn(),
      sendEvent: vi.fn(),
    };
    await h.handlers.get("quickbooks-sync-sweep")!({ step });
    expect(h.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfile: { user: { isActive: true } } }),
      }),
    );
  });
});
