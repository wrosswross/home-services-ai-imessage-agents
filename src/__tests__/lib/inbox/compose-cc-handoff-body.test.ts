import { describe, expect, it } from "vitest";

import { composeCcHandoffBody } from "@/lib/inbox/compose-cc-handoff-body";

describe("composeCcHandoffBody", () => {
  it("greets the customer and introduces the provider warmly", () => {
    const body = composeCcHandoffBody({
      customerFirstName: "Sarah",
      providerFirstName: "Mike",
      providerLastName: "Lopez",
      businessName: "Mike's Lawn Co.",
    });

    expect(body).toContain("Hi Sarah,");
    expect(body).toContain("Mike Lopez from Mike's Lawn Co.");
    expect(body).toContain("joining this email thread");
    expect(body).toContain("Mike Lopez copied on messages going forward");
  });

  it("falls back when names are missing", () => {
    const body = composeCcHandoffBody({
      customerFirstName: null,
      providerFirstName: null,
      providerLastName: null,
      businessName: "ATL Shine",
    });

    expect(body).toContain("Hi there,");
    expect(body).toContain("ATL Shine from ATL Shine");
  });
});
