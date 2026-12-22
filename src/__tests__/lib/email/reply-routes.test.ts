import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    emailReplyRoute: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

import { prisma } from "@/lib/prisma";
import {
  findReplyRoute,
  findUnsubscribeRoute,
  isRepliesAddress,
  newReplyCode,
  parseReplyCode,
  replyAddress,
  replyCodeForUid,
  saveReplyRoute,
  stripReplyTag,
} from "@/lib/email/reply-routes";

const routes = prisma.emailReplyRoute as unknown as {
  findUnique: ReturnType<typeof vi.fn>;
  findFirst: ReturnType<typeof vi.fn>;
  upsert: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  vi.clearAllMocks();
  routes.findUnique.mockResolvedValue(null);
  routes.findFirst.mockResolvedValue(null);
  routes.upsert.mockResolvedValue({});
});

describe("reply codes and addresses", () => {
  it("makes 12-character lowercase codes that survive the address round trip", () => {
    const code = newReplyCode();
    expect(code).toMatch(/^[a-z0-9]{12}$/);
    expect(parseReplyCode([replyAddress(code)])).toBe(code);
  });

  it("derives one stable code per calendar event", () => {
    const uid = "abc@mail.village.example.com";
    expect(replyCodeForUid(uid)).toBe(replyCodeForUid(uid));
    expect(replyCodeForUid(uid)).not.toBe(replyCodeForUid("other@x"));
  });

  it("reads the code case-insensitively and ignores other addresses", () => {
    expect(
      parseReplyCode(["someone@example.com", "Replies+K7F2QABC2345@Mail.Village.Example.com"]),
    ).toBe("k7f2qabc2345");
    expect(parseReplyCode(["replies@mail.village.example.com"])).toBeNull();
    expect(parseReplyCode(["hbk+k7f2qabc2345@mail.village.example.com"])).toBeNull();
    expect(parseReplyCode(["replies+k7f2qabc2345@elsewhere.example.com"])).toBeNull();
  });

  it("strips the tag only from the replies inbox", () => {
    expect(stripReplyTag("replies+abc123@mail.village.example.com")).toBe(
      "replies@mail.village.example.com",
    );
    expect(stripReplyTag("jane+work@example.com")).toBe("jane+work@example.com");
    expect(isRepliesAddress("Replies+x9y8z7@mail.village.example.com")).toBe(true);
    expect(isRepliesAddress("welcome@mail.village.example.com")).toBe(false);
  });
});

describe("saveReplyRoute", () => {
  it("lowercases the recipient and only overwrites with known values", async () => {
    await saveReplyRoute({
      code: "k7f2qabc2345",
      tenantId: "t1",
      kind: "calendar_invite",
      recipientEmail: "Jane@Example.com",
      conversationId: null,
    });
    const call = routes.upsert.mock.calls[0]![0];
    expect(call.create.recipientEmail).toBe("jane@example.com");
    expect(call.update).not.toHaveProperty("conversationId");
  });
});

describe("findReplyRoute", () => {
  it("uses the code first", async () => {
    routes.findUnique.mockResolvedValue({ code: "k7f2qabc2345", tenantId: "t1" });
    const route = await findReplyRoute({
      toEmails: ["replies+k7f2qabc2345@mail.village.example.com"],
      fromEmail: "jane@example.com",
    });
    expect(route?.tenantId).toBe("t1");
    expect(routes.findFirst).not.toHaveBeenCalled();
  });

  it("falls back to the latest customer route for the sender", async () => {
    routes.findFirst.mockResolvedValue({ code: "x", tenantId: "t2" });
    const route = await findReplyRoute({
      toEmails: ["replies@mail.village.example.com"],
      fromEmail: "Jane@Example.com",
      now: new Date("2026-10-04T00:00:00Z"),
    });
    expect(route?.tenantId).toBe("t2");
    const where = routes.findFirst.mock.calls[0]![0].where;
    expect(where.recipientEmail).toBe("jane@example.com");
    // Never routes by an unsubscribe or welcome code.
    expect(where.kind).toEqual({ in: ["email", "calendar_invite"] });
  });
});

describe("findUnsubscribeRoute", () => {
  it("returns only unsubscribe codes", async () => {
    routes.findUnique.mockResolvedValue({ kind: "email", tenantId: "t1" });
    expect(
      await findUnsubscribeRoute(["replies+k7f2qabc2345@mail.village.example.com"]),
    ).toBeNull();
    routes.findUnique.mockResolvedValue({
      kind: "unsubscribe",
      tenantId: "t1",
      recipientEmail: "jane@example.com",
    });
    expect(
      (await findUnsubscribeRoute(["replies+k7f2qabc2345@mail.village.example.com"]))
        ?.recipientEmail,
    ).toBe("jane@example.com");
  });
});
