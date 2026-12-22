import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auditCreate = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: { auditLog: { create: auditCreate } },
}));

describe("writeAuditLog", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    auditCreate.mockResolvedValue({ id: "audit-1" });
  });

  it("persists a durable AuditLog row with structured + metadata columns", async () => {
    const { writeAuditLog } = await import("@/records/lib/server/observability");
    writeAuditLog("auth.email_change_requested", "user-1", {
      targetType: "user",
      targetId: "user-1",
      ipAddress: "203.0.113.7",
      fromEmail: "old@example.com",
      toEmail: "new@example.com",
    });
    await new Promise((r) => setTimeout(r, 0));

    expect(auditCreate).toHaveBeenCalledTimes(1);
    const arg = auditCreate.mock.calls[0]![0] as {
      data: Record<string, unknown>;
    };
    expect(arg.data).toMatchObject({
      action: "auth.email_change_requested",
      actorUserId: "user-1",
      targetType: "user",
      targetId: "user-1",
      ipAddress: "203.0.113.7",
    });
    expect(arg.data.metadata).toEqual({
      fromEmail: "old@example.com",
      toEmail: "new@example.com",
    });
  });

  it("tolerates a null actor and absent detail", async () => {
    const { writeAuditLog } = await import("@/records/lib/server/observability");
    writeAuditLog("system.event", null);
    await new Promise((r) => setTimeout(r, 0));
    expect(auditCreate).toHaveBeenCalledWith({
      data: {
        action: "system.event",
        actorUserId: null,
        targetType: null,
        targetId: null,
        ipAddress: null,
        metadata: undefined,
      },
    });
  });
});

describe("captureException", () => {
  const origDsn = process.env.SENTRY_DSN;
  afterEach(() => {
    if (origDsn === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = origDsn;
    vi.restoreAllMocks();
  });

  it("structured-logs when no DSN is configured (fallback path)", async () => {
    delete process.env.SENTRY_DSN;
    delete process.env.NEXT_PUBLIC_SENTRY_DSN;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const { captureException } = await import("@/records/lib/server/observability");
    captureException(new Error("boom"), { context: "test" });
    await new Promise((r) => setTimeout(r, 0));
    expect(errSpy).toHaveBeenCalled();
    expect(String(errSpy.mock.calls[0]![0])).toContain("[observability] captureException");
  });
});
