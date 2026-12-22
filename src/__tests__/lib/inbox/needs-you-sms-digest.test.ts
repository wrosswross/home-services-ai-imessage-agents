import { describe, expect, it } from "vitest";

import {
  composeNeedsYouSmsDigest,
  summarizeNeedsYouTask,
} from "@/lib/inbox/needs-you-sms-digest";

describe("summarizeNeedsYouTask", () => {
  it("prefers service metadata over a frozen notification title", () => {
    const item = summarizeNeedsYouTask({
      title: "New quote request from Avery Hollis (test)",
      metadata: {
        customerName: "Avery Hollis (test)",
        serviceName: "Landscaping",
        quoteRequested: true,
      },
    });
    expect(item.summary).toBe("Landscaping quote for Avery");
    expect(item.verb).toBe("quote");
    expect(item.customerFirstName).toBe("Avery");
  });

  it("summarizes a booking title without service metadata", () => {
    const item = summarizeNeedsYouTask({
      title: "New booking from Clark",
    });
    expect(item.summary).toBe("booking from Clark");
    expect(item.verb).toBe("confirm");
  });

  it("keeps the anonymous placeholder title instead of quote for A", () => {
    const item = summarizeNeedsYouTask({
      title: "Send A homeowner a quote",
    });
    expect(item.summary).toBe("Send A homeowner a quote");
    expect(item.customerFirstName).toBeNull();
  });

  it("summarizes a drafted invoice", () => {
    const item = summarizeNeedsYouTask({
      title: "Review drafted invoice for Miles Mercer",
    });
    expect(item.summary).toBe("invoice for Miles");
    expect(item.verb).toBe("review");
  });
});

describe("composeNeedsYouSmsDigest", () => {
  it("returns null when there is nothing waiting", () => {
    expect(composeNeedsYouSmsDigest({ tasks: [], commitments: [] })).toBeNull();
  });

  it("lists tasks and commitments in one text", () => {
    const message = composeNeedsYouSmsDigest({
      tasks: [
        {
          summary: "landscaping quote for Miles",
          customerFirstName: "Miles",
          verb: "quote",
        },
        {
          summary: "booking from Clark",
          customerFirstName: "Clark",
          verb: "confirm",
        },
      ],
      commitments: [{ content: "call Georgia back" }],
    });
    expect(message).toBe(
      [
        "Waiting on you (3):",
        "1. landscaping quote for Miles",
        "2. booking from Clark",
        "3. call Georgia back",
        "To clear these, reply here via text message (quote Miles) or tap the bell in the Village app, then Needs You.",
      ].join("\n"),
    );
  });

  it("explains the Village app path when there is no named action", () => {
    const message = composeNeedsYouSmsDigest({
      tasks: [
        {
          summary: "message from Miles",
          customerFirstName: "Miles",
          verb: "reply",
        },
      ],
      commitments: [],
    });
    expect(message).toContain(
      "To clear these, reply here via text message with what you want Village to do or tap the bell in the Village app, then Needs You.",
    );
  });

  it("caps listed lines at 4 but keeps the true count", () => {
    const tasks = Array.from({ length: 6 }, (_, i) => ({
      summary: `item ${i + 1}`,
      customerFirstName: "Miles",
      verb: "quote" as const,
    }));
    const message = composeNeedsYouSmsDigest({ tasks, commitments: [] });
    expect(message).toContain("Waiting on you (6):");
    expect(message).toContain("1. item 1");
    expect(message).toContain("4. item 4");
    expect(message).not.toContain("item 5");
  });
});
