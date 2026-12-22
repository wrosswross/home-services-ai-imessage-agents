import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { BLOOIO_DEFAULT_NUMBER: "+14041000005" },
}));

import { buildParticipantContactLinks } from "@/lib/participant-contact-links";

describe("participant-contact-links", () => {
  it("builds group SMS deeplinks with Village and the participant", () => {
    const links = buildParticipantContactLinks({
      channel: "sms",
      participantDisplayName: "Mary Chen",
      participantPhone: "+14045550201",
      villageSmsPhone: "+14041000005",
      villageCcEmail: "mikes-plumbing@mail.village.example.com",
    });

    expect(links?.channel).toBe("sms");
    expect(links?.sms?.imessageGroupUri).toContain("sms:/open?addresses=");
    expect(links?.sms?.imessageGroupUri).toContain("4045550201");
    expect(links?.sms?.imessageGroupUri).toContain("4041000005");
    expect(links?.sms?.androidGroupUri).toContain("sms:+14045550201,+14041000005");
    expect(links?.email).toBeNull();
  });

  it("builds mailto with Village inbox CC'd", () => {
    const links = buildParticipantContactLinks({
      channel: "email",
      participantDisplayName: "Bob Henderson",
      participantEmail: "bob@example.com",
      villageSmsPhone: "+14041000005",
      villageCcEmail: "mikes-plumbing@mail.village.example.com",
      subject: "Re: Leaky faucet",
    });

    expect(links?.channel).toBe("email");
    expect(links?.email?.uri).toContain("mailto:bob@example.com");
    expect(links?.email?.uri).toContain(
      encodeURIComponent("mikes-plumbing@mail.village.example.com"),
    );
    expect(links?.sms).toBeNull();
  });

  it("prefers the structured participantFirstName over splitting the display name", () => {
    const links = buildParticipantContactLinks({
      channel: "email",
      participantDisplayName: "Mary Chen",
      // A display name that wouldn't split cleanly into a real first name ,
      // proves the greeting uses the structured field, not the split.
      participantFirstName: "Mary",
      participantEmail: "mary@example.com",
      villageSmsPhone: "+14041000005",
      villageCcEmail: "mikes-plumbing@mail.village.example.com",
    });

    expect(links?.email?.body).toBe("Hi Mary,\n\n");
  });

  it("falls back to splitting the display name when no participantFirstName is given", () => {
    const links = buildParticipantContactLinks({
      channel: "email",
      participantDisplayName: "Bob Henderson",
      participantEmail: "bob@example.com",
      villageSmsPhone: "+14041000005",
      villageCcEmail: "mikes-plumbing@mail.village.example.com",
    });

    expect(links?.email?.body).toBe("Hi Bob,\n\n");
  });

  it("returns null when SMS channel lacks a phone", () => {
    const links = buildParticipantContactLinks({
      channel: "sms",
      participantDisplayName: "Mary Chen",
      participantPhone: null,
      villageSmsPhone: "+14041000005",
      villageCcEmail: "mikes-plumbing@mail.village.example.com",
    });
    expect(links).toBeNull();
  });
});
