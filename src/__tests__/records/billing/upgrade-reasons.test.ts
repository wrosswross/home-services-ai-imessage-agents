import { describe, expect, it } from "vitest";
import {
  REASON_META,
  UPGRADE_REASONS,
  parseUpgradePayload,
  perksFor,
} from "@/records/lib/billing/upgrade-reasons";

describe("upgrade reasons", () => {
  it("gives every reason a plan, image, and meter rule", () => {
    for (const reason of UPGRADE_REASONS) {
      const meta = REASON_META[reason];
      expect(["GROWTH", "SCALE"]).toContain(meta.target);
      expect(["lite", "pro", "credits"]).toContain(meta.image);
    }
  });

  it("sells Pro for Pro-only features and Lite for Free hard stops", () => {
    for (const reason of ["analytics_job", "embed", "export", "proposals"] as const) {
      expect(REASON_META[reason].target).toBe("SCALE");
      expect(REASON_META[reason].image).toBe("pro");
    }
    for (const reason of ["quote_cap", "invoice_cap", "vinny_free", "crew_free"] as const) {
      expect(REASON_META[reason].target).toBe("GROWTH");
    }
    expect(REASON_META.vinny_overage.image).toBe("credits");
  });

  it("only hard stops keep a draft", () => {
    const keeps = UPGRADE_REASONS.filter((r) => REASON_META[r].keepsDraft);
    expect(keeps).toEqual(["quote_cap", "invoice_cap"]);
  });
});

describe("perksFor", () => {
  it("skips the perk the reason is about", () => {
    expect(perksFor("GROWTH", "quotes")).toEqual(["invoices", "vinny", "crew"]);
    expect(perksFor("SCALE", "proposals")).toEqual(["vinny", "crew", "analyticsJob"]);
  });

  it("returns three perks when nothing is skipped", () => {
    expect(perksFor("GROWTH", null)).toHaveLength(3);
  });
});

describe("parseUpgradePayload", () => {
  it("reads the payload off an API error body", () => {
    expect(
      parseUpgradePayload({
        error: "Monthly quote limit reached.",
        upgrade: {
          reason: "quote_cap",
          used: 10,
          included: 10,
          resetsOn: "2026-10-01T00:00:00.000Z",
          subjectName: "Maya Chen",
          documentId: "q1",
        },
      }),
    ).toEqual({
      reason: "quote_cap",
      used: 10,
      included: 10,
      resetsOn: "2026-10-01T00:00:00.000Z",
      subjectName: "Maya Chen",
      documentId: "q1",
    });
  });

  it("maps the older crew `cap` and Apple's vinny_pack", () => {
    expect(parseUpgradePayload({ upgrade: { reason: "crew_seat", used: 2, cap: 2 } })?.included).toBe(2);
    expect(parseUpgradePayload({ upgrade: { reason: "vinny_pack" } })?.reason).toBe("vinny_overage");
  });

  it("ignores unknown reasons and junk", () => {
    expect(parseUpgradePayload({ upgrade: { reason: "nope" } })).toBeNull();
    expect(parseUpgradePayload(null)).toBeNull();
    expect(parseUpgradePayload("quote_cap")).toBeNull();
  });
});
