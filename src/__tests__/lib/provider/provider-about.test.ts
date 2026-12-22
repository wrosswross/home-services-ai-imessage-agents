import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { formatProviderAboutBlock } from "@/lib/provider/provider-about";

const BASE = {
  businessName: "Shine Up",
  ownerFirstName: "Noe",
  area: "Pompano Beach, FL",
  services: ["Driveway washing", "House washing"],
  bio: "Family-run, we treat every driveway like our own.",
  ratingAvg: 4.86,
  ratingCount: 21,
  showRatings: true,
  jobsCompleted: 40,
};

describe("formatProviderAboutBlock", () => {
  it("gives the homeowner agent what it needs to speak for the business", () => {
    const block = formatProviderAboutBlock(BASE);
    expect(block).toContain("## About Shine Up");
    expect(block).toContain("you are never Noe");
    expect(block).toContain("Pompano Beach, FL");
    expect(block).toContain("Driveway washing, House washing");
    expect(block).toContain("treat every driveway like our own");
    expect(block).toContain("4.9 stars from 21 reviews");
    expect(block).toContain("40");
    expect(block).toContain("get_provider_service_menu");
    expect(block).not.toMatch(/[–—]/);
  });

  it("hides ratings the owner turned off and skips empty fields", () => {
    const block = formatProviderAboutBlock({
      ...BASE,
      ownerFirstName: null,
      bio: null,
      area: null,
      showRatings: false,
      jobsCompleted: 0,
    });
    expect(block).not.toContain("stars");
    expect(block).not.toContain("Owner:");
    expect(block).not.toContain("In their own words");
    expect(block).not.toContain("Jobs completed");
  });
});
