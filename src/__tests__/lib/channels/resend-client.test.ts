import { describe, it, expect, vi, beforeEach } from "vitest";

const envMock = vi.hoisted(() => ({ RESEND_API_KEY: "re_test_key" as string | undefined }));
vi.mock("@/lib/env", () => ({ env: envMock }));

import { resendSendEmail } from "@/lib/channels/resend/client";

function ok(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

beforeEach(() => {
  envMock.RESEND_API_KEY = "re_test_key";
});

describe("resendSendEmail", () => {
  it("posts Resend's field names, with the idempotency key as a header", async () => {
    const fetcher = vi.fn().mockResolvedValue(ok({ id: "re_1" }));
    const result = await resendSendEmail(
      {
        from: '"Shine via Village" <replies@mail.village.example.com>',
        to: ["jane@example.com"],
        replyTo: "replies+abc123def456@mail.village.example.com",
        subject: "Invitation",
        text: "See you",
        attachments: [{ filename: "invite.ics", content: "QkVHSU4=", contentType: "text/calendar" }],
        idempotencyKey: "k1",
      },
      fetcher as unknown as typeof fetch,
    );

    expect(result).toEqual({ status: "sent", id: "re_1" });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer re_test_key",
      "Idempotency-Key": "k1",
    });
    const body = JSON.parse(init.body);
    expect(body.reply_to).toBe("replies+abc123def456@mail.village.example.com");
    expect(body.attachments[0]).toEqual({
      filename: "invite.ics",
      content: "QkVHSU4=",
      content_type: "text/calendar",
    });
  });

  it("turns an API error into a failed result", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue(ok({ name: "validation_error", message: "Invalid `from`" }, 422));
    const result = await resendSendEmail(
      { from: "x", to: ["a@b.example.com"], subject: "s", text: "t" },
      fetcher as unknown as typeof fetch,
    );
    expect(result).toEqual({ status: "failed", error: "resend_422: Invalid `from`" });
  });

  it("fails without calling out when no key is set", async () => {
    envMock.RESEND_API_KEY = undefined;
    const fetcher = vi.fn();
    const result = await resendSendEmail(
      { from: "x", to: ["a@b.example.com"], subject: "s", text: "t" },
      fetcher as unknown as typeof fetch,
    );
    expect(result).toEqual({ status: "failed", error: "resend_not_configured" });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
