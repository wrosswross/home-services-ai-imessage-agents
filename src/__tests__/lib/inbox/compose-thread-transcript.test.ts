import { describe, it, expect } from "vitest";

import { composeThreadTranscript } from "@/lib/inbox/compose-thread-transcript";

describe("composeThreadTranscript", () => {
  it("formats inbound and outbound messages in order", () => {
    const text = composeThreadTranscript({
      customerDisplayName: "Avery Hollis",
      subject: "Pressure washing inquiry",
      messages: [
        {
          direction: "inbound",
          createdAt: new Date("2026-06-09T18:29:00.000Z"),
          authorLabel: "Avery Hollis",
          bodyText: "Are you free next Sunday?",
        },
        {
          direction: "outbound",
          createdAt: new Date("2026-06-09T18:30:00.000Z"),
          authorLabel: "Avery Hollis",
          bodyText: "I can check availability for you.",
        },
      ],
    });

    expect(text).toContain("Email thread with Avery Hollis");
    expect(text).toContain("Subject: Pressure washing inquiry");
    expect(text).toContain("Are you free next Sunday?");
    expect(text).toContain("Village:");
    expect(text).toContain("I can check availability for you.");
  });
});
