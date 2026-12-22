import { describe, it, expect } from "vitest";

import {
  formatThreadPreview,
  getChannelPillMeta,
  isUnreadConversation,
  isUnreadThread,
  providerLastReadAt,
  truncatePreview,
} from "@/lib/inbox/format-thread-preview";

describe("formatThreadPreview", () => {
  it("uses subject for email threads", () => {
    expect(
      formatThreadPreview({
        channel: "email",
        body: "Long body text",
        bodyText: null,
        subject: "Re: Gutter cleaning quote",
      }),
    ).toBe("Re: Gutter cleaning quote");
  });

  it("uses body for SMS threads", () => {
    expect(
      formatThreadPreview({
        channel: "sms",
        body: "Thursday afternoon works",
        bodyText: null,
        subject: null,
      }),
    ).toBe("Thursday afternoon works");
  });

  it("truncates long previews", () => {
    const long = "a".repeat(150);
    expect(formatThreadPreview({
      channel: "sms",
      body: long,
      bodyText: null,
      subject: null,
    }).length).toBeLessThanOrEqual(120);
  });
});

describe("truncatePreview", () => {
  it("adds ellipsis when over max", () => {
    expect(truncatePreview("hello world", 5)).toBe("hell…");
  });
});

describe("getChannelPillMeta", () => {
  it("maps sms to Text pill", () => {
    expect(getChannelPillMeta("sms")).toEqual({ channel: "sms", label: "Text" });
  });

  it("maps email to Email pill", () => {
    expect(getChannelPillMeta("email")).toEqual({ channel: "email", label: "Email" });
  });
});

describe("isUnreadConversation parity (list / briefing / summary)", () => {
  const inbound = new Date("2026-08-16T12:00:00.000Z");
  const outbound = new Date("2026-08-16T11:00:00.000Z");
  const readAfter = new Date("2026-08-16T12:05:00.000Z");
  const readBefore = new Date("2026-08-16T11:00:00.000Z");

  const cases: Array<{
    name: string;
    input: Parameters<typeof isUnreadConversation>[0];
    unread: boolean;
  }> = [
    {
      name: "opened after inbound",
      input: {
        lastDirection: "inbound",
        lastReadAt: readAfter,
        lastInboundAt: inbound,
        lastOutboundAt: outbound,
      },
      unread: false,
    },
    {
      name: "inbound after open",
      input: {
        lastDirection: "inbound",
        lastReadAt: readBefore,
        lastInboundAt: inbound,
        lastOutboundAt: outbound,
      },
      unread: true,
    },
    {
      name: "never opened, inbound newer than outbound",
      input: {
        lastDirection: "inbound",
        lastInboundAt: inbound,
        lastOutboundAt: outbound,
      },
      unread: true,
    },
    {
      name: "never opened, outbound newer than inbound",
      input: {
        lastDirection: "inbound",
        lastInboundAt: outbound,
        lastOutboundAt: inbound,
      },
      unread: false,
    },
    {
      name: "inbound only, never opened",
      input: { lastDirection: "inbound", lastInboundAt: inbound },
      unread: true,
    },
    {
      name: "no timestamps, last message inbound",
      input: { lastDirection: "inbound" },
      unread: true,
    },
    {
      name: "no timestamps, last message outbound",
      input: { lastDirection: "outbound" },
      unread: false,
    },
    {
      name: "empty thread",
      input: { lastDirection: null },
      unread: false,
    },
  ];

  it.each(cases)("$name", ({ input, unread }) => {
    // List rows pass lastDirection via isUnreadThread; briefing/summary omit it
    // when timestamps are present. Both must agree on the shared contract.
    expect(isUnreadConversation(input)).toBe(unread);
    expect(
      isUnreadThread(input.lastDirection ?? null, {
        lastReadAt: input.lastReadAt,
        lastInboundAt: input.lastInboundAt,
        lastOutboundAt: input.lastOutboundAt,
      }),
    ).toBe(unread);
    if (input.lastInboundAt) {
      expect(
        isUnreadConversation({
          lastReadAt: input.lastReadAt,
          lastInboundAt: input.lastInboundAt,
          lastOutboundAt: input.lastOutboundAt,
        }),
      ).toBe(unread);
    }
  });
});

describe("isUnreadThread", () => {
  it("marks inbound last message as unread", () => {
    expect(isUnreadThread("inbound")).toBe(true);
    expect(isUnreadThread("outbound")).toBe(false);
    expect(isUnreadThread(null)).toBe(false);
  });
});

describe("providerLastReadAt", () => {
  it("uses the latest provider stamp and ignores other roles", () => {
    expect(
      providerLastReadAt([
        { role: "homeowner", lastReadAt: new Date("2026-08-16T13:00:00.000Z") },
        { role: "provider", lastReadAt: new Date("2026-08-16T11:00:00.000Z") },
        { role: "provider", lastReadAt: new Date("2026-08-16T12:00:00.000Z") },
        { role: "provider", lastReadAt: null },
      ]),
    ).toEqual(new Date("2026-08-16T12:00:00.000Z"));
  });

  it("returns null when no provider has a lastReadAt", () => {
    expect(providerLastReadAt([{ role: "provider", lastReadAt: null }])).toBeNull();
  });
});
