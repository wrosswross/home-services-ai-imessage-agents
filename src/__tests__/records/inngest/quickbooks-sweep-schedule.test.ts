import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/records/inngest/client", () => ({ inngest: { createFunction: vi.fn(() => ({})) } }));
vi.mock("@/records/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/records/lib/quickbooks/api", () => ({ QboThrottledError: class extends Error {} }));
vi.mock("@/records/lib/quickbooks/different-company", () => ({ clearStalePendingGrants: vi.fn() }));
vi.mock("@/records/lib/quickbooks/queue", () => ({ QUICKBOOKS_SYNC_EVENT: "quickbooks/sync" }));
vi.mock("@/records/lib/quickbooks/run-sync", () => ({ runQuickBooksSync: vi.fn() }));
vi.mock("@/records/lib/quickbooks/sync-events", () => ({ pruneSyncEvents: vi.fn() }));
vi.mock("@/records/lib/server/observability", () => ({ captureException: vi.fn() }));

describe("QuickBooks sweep schedule", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("runs once a day on sandbox keys", async () => {
    vi.stubEnv("QBO_ENVIRONMENT", "sandbox");
    const { QUICKBOOKS_SWEEP_CRON } = await import("@/records/inngest/functions/quickbooks-sync");
    expect(QUICKBOOKS_SWEEP_CRON).toBe("37 10 * * *");
  });

  it("runs hourly on production keys", async () => {
    vi.stubEnv("QBO_ENVIRONMENT", "production");
    const { QUICKBOOKS_SWEEP_CRON } = await import("@/records/inngest/functions/quickbooks-sync");
    expect(QUICKBOOKS_SWEEP_CRON).toBe("37 * * * *");
  });
});
