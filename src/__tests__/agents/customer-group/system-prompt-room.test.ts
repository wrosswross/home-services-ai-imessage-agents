import { describe, it, expect } from "vitest";

import { buildCustomerGroupSystemPrompt } from "@/agents/customer-group/system-prompt";
import type { Ctx } from "@/lib/resolver";

const SNAPSHOT = {
  providerProfileId: "tenant-1",
  businessName: "Village Homes",
  ownerFirstName: "Avery",
  ownerLastName: "Hollis",
  ownerPhone: "+14041000006",
  zip: "30301",
  city: "Atlanta",
  state: "GA",
  serviceAreaZips: ["30301"],
  tier: "STARTING",
  ratingAvg: 4.8,
  ratingCount: 12,
  jobsCompleted: 40,
  isAvailable: true,
  acceptsOnlinePayment: true,
};

function baseCtx(participants: Ctx["participants"], role: Ctx["role"] = "homeowner"): Ctx {
  return {
    conversationId: "conv-group-1",
    mode: "customer_group",
    channel: "sms",
    tenantId: "tenant-1",
    actorId: "actor-remy",
    role,
    participants,
    scopedToProviderProfileId: null,
  };
}

const FORBIDDEN = [
  "flagged",
  "flag ",
  "one-off",
  "People miss group texts",
  "not a substitute",
  "sit between",
  "privately ping",
  "I can't send quotes",
  "only Avery can",
  "Check Inbox",
];

describe("buildCustomerGroupSystemPrompt room awareness", () => {
  it("when the provider is in the thread, speaks second person and never flags them", () => {
    const prompt = buildCustomerGroupSystemPrompt(
      baseCtx([
        { actorId: "actor-owner", role: "provider", name: "Avery Hollis" },
        { actorId: "actor-remy", role: "homeowner", name: "Remy" },
      ]),
      SNAPSHOT,
      false,
      "sms",
      null,
      undefined,
      { providerInRoom: true, providerFirstName: "Avery" },
    );

    const lower = prompt.toLowerCase();
    for (const phrase of FORBIDDEN) {
      expect(lower).not.toContain(phrase.toLowerCase());
    }
    expect(prompt).toContain(
      'The provider (Avery) is in this thread. Speak to them as "you" or by first name in second person when they address you. Questions for them go through request_callback, never in front of the customer.',
    );
    expect(prompt).toContain("Locked in");
    // Quotes are handled in the provider's own thread, never drafted here.
    expect(prompt).toContain("taskKind quote_requested");
    expect(prompt).toContain("Never post a draft or a price breakdown in the group");
  });

  // The group had no create-booking tool, so the agent's only move each
  // turn was to ask the provider again, nine times, and finally to tell him to
  // add the job himself.
  it("tells the agent booking is its own job, and names the tool that does it", () => {
    const prompt = buildCustomerGroupSystemPrompt(
      baseCtx([
        { actorId: "actor-owner", role: "provider", name: "Avery Hollis" },
        { actorId: "actor-remy", role: "homeowner", name: "Remy" },
      ]),
      SNAPSHOT,
      false,
      "sms",
      null,
      undefined,
      { providerInRoom: true, providerFirstName: "Avery" },
    );

    expect(prompt).toContain("send_calendar_invite");
    expect(prompt).toContain("Never tell the provider to add it themselves");
    expect(prompt).toContain("Saved working hours are not a hard no");
    expect(prompt).toContain("A decision holds");
  });

  // The DM asked the provider for Remy's email and phone while the group
  // with Remy was open.
  it("routes a fact to whoever owns it", () => {
    const prompt = buildCustomerGroupSystemPrompt(
      baseCtx([
        { actorId: "actor-owner", role: "provider", name: "Avery Hollis" },
        { actorId: "actor-remy", role: "homeowner", name: "Remy" },
      ]),
      SNAPSHOT,
      false,
      "sms",
      null,
      undefined,
      { providerInRoom: true, providerFirstName: "Avery" },
    );

    expect(prompt).toContain("## Judgment: who owns the answer");
    expect(prompt).toContain("The customer owns:");
    expect(prompt).toContain("The provider owns:");
    expect(prompt).toContain("you are asking the wrong person");
  });

  it("when the provider is not in the thread, request_callback is how you reach them", () => {
    const prompt = buildCustomerGroupSystemPrompt(
      baseCtx([{ actorId: "actor-remy", role: "homeowner", name: "Remy" }]),
      SNAPSHOT,
      false,
      "sms",
      null,
      undefined,
      { providerInRoom: false, providerFirstName: null },
    );

    expect(prompt).toContain(
      "The provider is NOT in this thread. request_callback is how you reach them.",
    );
    expect(prompt).toContain("request_callback is how you ask the provider anything");
    expect(prompt).not.toContain("The provider (Avery) is in this thread");
  });
});
