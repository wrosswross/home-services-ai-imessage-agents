import { describe, expect, it } from "vitest";

import { composeDelegateBody } from "@/lib/inbox/compose-delegate-body";

describe("composeDelegateBody", () => {
  it("formats quick actions with auditable prefix", () => {
    const body = composeDelegateBody({
      quickAction: "running_late",
      contactDisplayName: "Sarah Chen",
      channel: "email",
    });

    expect(body).toContain("[Inbox · Re: Sarah Chen · email]");
    expect(body).toContain("Tell Sarah Chen I'm running late.");
  });

  it("merges quick action and free text", () => {
    const body = composeDelegateBody({
      quickAction: "running_late",
      message: "traffic, 20 min",
      contactDisplayName: "Sarah Chen",
      channel: "sms",
    });

    expect(body).toContain("Tell Sarah Chen I'm running late. traffic, 20 min");
  });

  it("supports custom-only delegate text", () => {
    const body = composeDelegateBody({
      quickAction: "custom",
      message: "Ask if Friday morning still works",
      contactDisplayName: "James Park",
      channel: "sms",
    });

    expect(body).toContain("Ask if Friday morning still works");
    expect(body).not.toContain("Mark me on my way");
  });

  it("handles confirm_pending without a contact name", () => {
    const body = composeDelegateBody({
      quickAction: "confirm_pending",
      contactDisplayName: null,
      channel: "sms",
    });

    expect(body).toContain("[Inbox · Re: Customer · sms]");
    expect(body).toContain("Yes, send it.");
  });

  it("uses crew member copy when contactKind is crew and name is missing", () => {
    const body = composeDelegateBody({
      quickAction: "running_late",
      contactDisplayName: null,
      contactKind: "crew",
      channel: "sms",
    });

    expect(body).toContain("[Inbox · Re: Crew member · sms]");
    expect(body).toContain("Tell the crew member I'm running late.");
    expect(body).not.toContain("the customer");
  });

  it("throws when no quick action or message is provided", () => {
    expect(() =>
      composeDelegateBody({
        contactDisplayName: "Any",
        channel: "sms",
      }),
    ).toThrow(/requires quickAction or message/i);
  });

  it("supports the task-detail quick actions", () => {
    expect(
      composeDelegateBody({
        quickAction: "draft_invoice",
        contactDisplayName: "Karen",
        channel: "sms",
      }),
    ).toContain("Draft an invoice for Karen");

    expect(
      composeDelegateBody({
        quickAction: "send_reminder",
        contactDisplayName: "Karen",
        channel: "sms",
      }),
    ).toMatch(/payment URL/i);

    expect(
      composeDelegateBody({
        quickAction: "ask_for_photos",
        contactDisplayName: "Karen",
        channel: "sms",
      }),
    ).toContain("Ask Karen to send photos");

    expect(
      composeDelegateBody({
        quickAction: "propose_times",
        contactDisplayName: "Karen",
        channel: "sms",
      }),
    ).toContain("propose two or three open times to Karen");

    expect(
      composeDelegateBody({
        quickAction: "reject_pending",
        contactDisplayName: null,
        channel: "sms",
      }),
    ).toContain("No, don't send it.");
  });
});
