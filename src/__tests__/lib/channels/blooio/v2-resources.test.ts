import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    BLOOIO_API_KEY: "test-api-key",
    BLOOIO_API_URL: undefined,
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import {
  blooioGetContactCapabilities,
  blooioListGroupMembers,
  blooioSendPoll,
} from "@/lib/channels/blooio/v2-resources";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("blooioGetContactCapabilities", () => {
  it("reads imessage from the v2 capabilities object", async () => {
    const spy = vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          contact: "+14045550101",
          capabilities: { imessage: true, sms: true },
        }),
        { status: 200 },
      ),
    );

    const caps = await blooioGetContactCapabilities("+14045550101");
    expect(caps).toEqual({
      contact: "+14045550101",
      imessage: true,
      sms: true,
      facetime: false,
    });
    expect(String(spy.mock.calls[0]![0])).toContain(
      "/contacts/%2B14045550101/capabilities",
    );
  });
});

describe("blooioListGroupMembers", () => {
  it("accepts a data array of members", async () => {
    vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: [{ contact_id: "c1", identifier: "+14045550101", name: "Ada" }],
        }),
        { status: 200 },
      ),
    );

    const members = await blooioListGroupMembers("grp_1");
    expect(members).toEqual([
      { contactId: "c1", identifier: "+14045550101", name: "Ada" },
    ]);
  });
});

describe("blooioSendPoll", () => {
  it("posts title and options with an Idempotency-Key", async () => {
    const spy = vi.spyOn(global, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ poll_id: "poll_1" }), { status: 200 }),
    );

    const result = await blooioSendPoll({
      fromPhoneE164: "+14041000005",
      chatId: "+14045550101",
      title: "Are you a home service provider, or do you need work at your house?",
      options: ["Yes, I run a home service", "No, I need work at my house"],
      idempotencyKey: "poll-key-1",
    });

    expect(result).toEqual({ ok: true, pollId: "poll_1" });
    const [url, init] = spy.mock.calls[0]!;
    expect(String(url)).toContain("/chats/%2B14045550101/polls");
    expect((init?.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "poll-key-1",
    );
    expect(JSON.parse(init?.body as string)).toEqual({
      title: "Are you a home service provider, or do you need work at your house?",
      options: ["Yes, I run a home service", "No, I need work at my house"],
    });
  });
});
