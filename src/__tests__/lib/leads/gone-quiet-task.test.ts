// The lead went quiet Needs You item's wording (board Leads 2).
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { goneQuietPreview } from "@/lib/leads/gone-quiet-task";

describe("goneQuietPreview", () => {
  it("names the person, the quote and the ask", () => {
    expect(
      goneQuietPreview(
        {
          customerName: "Chris Patel",
          valueCents: 65000,
          serviceSummary: "Roof wash",
          quote: { id: "q", status: "viewed", totalCents: 65000, sentAt: "", viewedAt: null, services: [] },
        },
        9,
        2,
      ),
    ).toBe("Chris Patel, $650 roof wash. No reply in 9 days. I nudged twice. Mark Chris unresponsive?");
  });

  it("says once when only one nudge went", () => {
    expect(goneQuietPreview({ customerName: "Chris Patel", valueCents: null, serviceSummary: null, quote: null }, 32, 1)).toBe(
      "Chris Patel. No reply in 32 days. I nudged once. Mark Chris unresponsive?",
    );
  });
});
