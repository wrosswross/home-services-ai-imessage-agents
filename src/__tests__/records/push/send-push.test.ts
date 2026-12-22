import { beforeEach, describe, expect, it, vi } from "vitest";

// Mock APNs network layer. `Notification` returns a plain object so we can
// assert on what would be sent; `sendMany` is controlled per-test.
const sendMany = vi.fn();
vi.mock("apns2", () => ({
  ApnsClient: vi.fn().mockImplementation(() => ({ sendMany })),
  Notification: vi.fn().mockImplementation((deviceToken: string, options: unknown) => ({
    deviceToken,
    options,
  })),
  Errors: { badDeviceToken: "BadDeviceToken", unregistered: "Unregistered" },
}));

const findMany = vi.fn();
const deleteMany = vi.fn();
vi.mock("@/records/lib/prisma", () => ({
  prisma: { pushDevice: { findMany, deleteMany } },
}));

function configureApns() {
  process.env.APPLE_TEAM_ID = "TEAM123456";
  process.env.APNS_KEY_ID = "KEY1234567";
  process.env.APNS_SIGNING_KEY = "-----BEGIN PRIVATE KEY-----\\nabc\\n-----END PRIVATE KEY-----";
  process.env.APNS_BUNDLE_ID = "com.example.village";
}

function unconfigureApns() {
  delete process.env.APPLE_TEAM_ID;
  delete process.env.APNS_KEY_ID;
  delete process.env.APNS_SIGNING_KEY;
  delete process.env.APNS_BUNDLE_ID;
}

describe("normalizeData", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("coerces primitive values to strings", async () => {
    const { normalizeData } = await import("@/records/lib/push");
    expect(normalizeData({ booking_id: 42, ok: true })).toEqual({
      booking_id: "42",
      ok: "true",
    });
  });

  it("JSON-stringifies nested objects and drops null/undefined", async () => {
    const { normalizeData } = await import("@/records/lib/push");
    expect(normalizeData({ nested: { a: 1 }, skip: null, gone: undefined })).toEqual({
      nested: '{"a":1}',
    });
  });

  it("returns an empty object for non-object input", async () => {
    const { normalizeData } = await import("@/records/lib/push");
    expect(normalizeData(null)).toEqual({});
    expect(normalizeData("hello")).toEqual({});
  });
});

describe("sendPushToUser", () => {
  beforeEach(() => {
    vi.resetModules();
    [sendMany, findMany, deleteMany].forEach((m) => m.mockReset());
    configureApns();
  });

  it("does nothing when push is not configured", async () => {
    unconfigureApns();
    const { sendPushToUser } = await import("@/records/lib/push");
    await sendPushToUser({ userId: "u1", title: "Hi", body: "there" });
    expect(findMany).not.toHaveBeenCalled();
    expect(sendMany).not.toHaveBeenCalled();
  });

  it("does nothing when the user has no registered devices", async () => {
    findMany.mockResolvedValueOnce([]);
    const { sendPushToUser } = await import("@/records/lib/push");
    await sendPushToUser({ userId: "u1", title: "Hi", body: "there" });
    expect(sendMany).not.toHaveBeenCalled();
  });

  it("sends one notification per device with title/body/data", async () => {
    findMany.mockResolvedValueOnce([{ token: "tokA" }, { token: "tokB" }]);
    sendMany.mockResolvedValueOnce([{}, {}]);
    const { sendPushToUser } = await import("@/records/lib/push");
    await sendPushToUser({
      userId: "u1",
      title: "New Booking",
      body: "Ada wants lawn care",
      data: { booking_id: "b1" },
    });

    expect(sendMany).toHaveBeenCalledTimes(1);
    const sent = sendMany.mock.calls[0]![0] as Array<{
      deviceToken: string;
      options: { alert: { title: string; body: string }; data: Record<string, string> };
    }>;
    expect(sent.map((n) => n.deviceToken)).toEqual(["tokA", "tokB"]);
    expect(sent[0]!.options.alert).toEqual({
      title: "New Booking",
      body: "Ada wants lawn care",
    });
    expect(sent[0]!.options.data).toEqual({ booking_id: "b1" });
  });

  it("prunes tokens APNs reports as invalid (BadDeviceToken / Unregistered)", async () => {
    findMany.mockResolvedValueOnce([{ token: "good" }, { token: "dead1" }, { token: "dead2" }]);
    sendMany.mockResolvedValueOnce([
      {},
      { error: { reason: "BadDeviceToken", notification: { deviceToken: "dead1" } } },
      { error: { reason: "Unregistered", notification: { deviceToken: "dead2" } } },
    ]);
    const { sendPushToUser } = await import("@/records/lib/push");
    await sendPushToUser({ userId: "u1", title: "Hi", body: "there" });

    expect(deleteMany).toHaveBeenCalledWith({
      where: { token: { in: ["dead1", "dead2"] } },
    });
  });

  it("does not prune on transient errors (e.g. TooManyRequests)", async () => {
    findMany.mockResolvedValueOnce([{ token: "good" }]);
    sendMany.mockResolvedValueOnce([
      { error: { reason: "TooManyRequests", notification: { deviceToken: "good" } } },
    ]);
    const { sendPushToUser } = await import("@/records/lib/push");
    await sendPushToUser({ userId: "u1", title: "Hi", body: "there" });
    expect(deleteMany).not.toHaveBeenCalled();
  });
});
