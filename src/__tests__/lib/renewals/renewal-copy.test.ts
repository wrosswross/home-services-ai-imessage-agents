import { describe, expect, it } from "vitest";

import { leftOutSentence } from "@/lib/renewals/renewal-card";
import {
  CHANGE_OR_END_LINE,
  renewalAskText,
  renewalOfferText,
  renewalReminderText,
  renewalYesReply,
  type RenewalCopyInput,
} from "@/lib/renewals/renewal-copy";
import { renewalTaskCopy } from "@/lib/renewals/renewal-needs-you";
import { UNNAMED_PLAN } from "@/lib/renewals/renewal-rows";

const TZ = "America/New_York";

const marcus: RenewalCopyInput = {
  firstName: "Marcus",
  businessName: "Ridgeline Lawn & Wash",
  planName: "Mowing every 2 weeks",
  serviceName: "Mowing",
  // Tue Mar 2 2027, 9:00 New York.
  firstVisitAt: new Date("2027-03-02T14:00:00Z"),
  newPriceCents: 8900,
  oldPriceCents: 8500,
  // End of Feb 15 2027, New York.
  respondBy: new Date("2027-02-16T04:59:59Z"),
  timeZone: TZ,
};

describe("plan renewal texts", () => {
  it("asks once, as drawn", () => {
    expect(renewalAskText(marcus)).toBe(
      "Hi Marcus, it's Ridgeline Lawn & Wash. Your mowing every 2 weeks can start back Tue, Mar 2 at $89 a visit. Would you like us to keep your spot? Just let us know by Feb 15.",
    );
  });

  it("names a plan with no title or service the way the autopay terms do", () => {
    // Terms: "under my recurring service plan".
    expect(renewalAskText({ ...marcus, planName: UNNAMED_PLAN, serviceName: null })).toBe(
      "Hi Marcus, it's Ridgeline Lawn & Wash. Your recurring service plan can start back Tue, Mar 2 at $89 a visit. Would you like us to keep your spot? Just let us know by Feb 15.",
    );
  });

  it("reminds on Feb 8, as drawn, naming the new price when it changed", () => {
    expect(renewalReminderText({ ...marcus, firstName: "Rob", newPriceCents: 8500 })).toBe(
      "Hi Rob, it's Ridgeline Lawn & Wash again. Would you like us to keep your Tuesday mowing spot this season? Just let us know by Feb 15.",
    );
    expect(renewalReminderText({ ...marcus, firstName: "Rob" })).toBe(
      "Hi Rob, it's Ridgeline Lawn & Wash again. Would you like us to keep your Tuesday mowing spot this season at $89 a visit? Just let us know by Feb 15.",
    );
  });

  it("never mentions the old price", () => {
    for (const text of [
      renewalAskText(marcus),
      renewalReminderText(marcus),
      renewalAskText({ ...marcus, newPriceCents: 8000 }),
      renewalReminderText({ ...marcus, newPriceCents: 8000 }),
    ]) {
      expect(text).not.toContain("$85");
      expect(text).not.toMatch(/up from|down from/);
    }
  });

  it("confirms a yes, as drawn", () => {
    expect(renewalYesReply({ firstVisitAt: marcus.firstVisitAt, timeZone: TZ })).toBe(
      "You're set for Tue, Mar 2. We'll text you the day before.",
    );
  });

  it("words a kept price and a missing name plainly", () => {
    expect(renewalAskText({ ...marcus, newPriceCents: 8500 })).toContain("at $85 a visit. Would you");
    expect(renewalAskText({ ...marcus, firstName: null })).toMatch(/^Hi, it's Ridgeline/);
  });

  it("offers the owner's price, or the cadence they asked for, with one question", () => {
    expect(renewalOfferText({ ...marcus, newPriceCents: 8500 })).toBe(
      "Hi Marcus, it's Ridgeline Lawn & Wash. We can keep your mowing every 2 weeks at $85 a visit, starting Tue, Mar 2. Would you like us to keep your spot? Just let us know by Feb 15.",
    );
    expect(
      renewalOfferText({ ...marcus, firstName: "Tony", change: { frequency: "weekly", interval: 2 } }),
    ).toBe(
      "Hi Tony, it's Ridgeline Lawn & Wash. We can keep your mowing every 2 weeks at $89 a visit, starting Tue, Mar 2. Would you like us to keep your spot? Just let us know by Feb 15.",
    );
  });

  it("keeps the change line to the approved words", () => {
    expect(CHANGE_OR_END_LINE).toBe("To make a change or end your plan, just text us.");
  });
});

describe("Vinny's renewal card note and Needs You items", () => {
  it("names who was left out, as drawn", () => {
    expect(
      leftOutSentence([
        { agreementId: "1", customerName: "Dana Whitfield", reason: "owes_money", owedCents: 17000 },
        { agreementId: "2", customerName: "Greg Lawson", reason: "owes_money", owedCents: 13000 },
        { agreementId: "3", customerName: "Paul Becker", reason: "selling", owedCents: 0 },
      ]),
    ).toBe("I left out Dana and Greg, who owe money, and Paul, who's selling.");
    expect(leftOutSentence([])).toBeNull();
  });

  it("files every no for the owner with End plan or Offer a price", () => {
    expect(
      renewalTaskCopy(
        { customerName: "Paul Becker", oldPriceCents: 8500, newPriceCents: 8900 },
        "no",
        "Selling the house in March",
      ),
    ).toEqual({
      title: "Said no: Paul Becker",
      preview: "Selling the house in March. End the plan, or offer a price?",
    });
    expect(
      renewalTaskCopy({ customerName: "Ann Lee", oldPriceCents: 8500, newPriceCents: 8900 }, "autopay_off", "")
        .preview,
    ).toContain("paid by link");
    expect(
      renewalTaskCopy({ customerName: "Ann Lee", oldPriceCents: 8500, newPriceCents: 8900 }, "late_yes", "").title,
    ).toBe("Late yes: Ann Lee");
  });

  it("files a change and a price objection the way the board shows them", () => {
    expect(
      renewalTaskCopy(
        { customerName: "Tony Reyes", oldPriceCents: 6500, newPriceCents: 6800 },
        "change",
        "Asked to go from weekly to every 2 weeks next season. That's $89 a visit",
      ),
    ).toEqual({
      title: "Wants a change: Tony Reyes",
      preview: "Asked to go from weekly to every 2 weeks next season. That's $89 a visit.",
    });
    expect(
      renewalTaskCopy(
        { customerName: "Lena Marsh", oldPriceCents: 8500, newPriceCents: 8900 },
        "price",
        "Said the new price is too high.",
      ),
    ).toEqual({
      title: "Said no: Lena Marsh",
      preview: "Said the new price is too high. End the plan, or offer to keep $85?",
    });
  });
});
