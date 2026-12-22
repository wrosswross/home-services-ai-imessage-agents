import { describe, expect, it } from "vitest";

import {
  composeApprovalReceipt,
  receiptCopyIsTruthful,
  resolveOptionName,
  shortApprovalReference,
} from "@/lib/present/approval-receipt-copy";
import { buildApprovalReceiptUrl } from "@/lib/present/approval-receipt-url";
import { maskDestination } from "@/lib/present/mask-destination";

const TOKEN = "abcToken123";

describe("approval receipt copy", () => {
  it("names the option, totals, reference, stable /p/{token} link, and follow-up", () => {
    const body = composeApprovalReceipt({
      optionName: "Full clean",
      oneTimeCents: 18500,
      recurringCents: 4500,
      approvalReference: "A1B2C3D4",
      token: TOKEN,
      providerName: "Shine Co",
    });

    expect(body).toContain("You approved Full clean.");
    expect(body).toContain("One-time total: $185.00.");
    expect(body).toContain("Recurring total: $45.00.");
    expect(body).toContain("Approval reference: A1B2C3D4.");
    expect(body).toContain("https://village.example.com/p/abcToken123");
    expect(body).toContain("Shine Co will follow up with the written quote.");
    expect(receiptCopyIsTruthful(body)).toBe(true);
  });

  it("omits a zero recurring total and never claims the quote was sent or accepted", () => {
    const body = composeApprovalReceipt({
      optionName: "Selected work",
      oneTimeCents: 9900,
      recurringCents: 0,
      approvalReference: "FEEDFACE",
      token: TOKEN,
      providerName: "Maya",
    });

    expect(body).not.toMatch(/recurring/i);
    expect(body.toLowerCase()).not.toContain("quote sent");
    expect(body.toLowerCase()).not.toContain("quote accepted");
    expect(body.toLowerCase()).not.toContain("sent your quote");
    expect(body).not.toContain("\u2014");
  });

  it("builds the stable production receipt URL from the session token", () => {
    expect(buildApprovalReceiptUrl("tok_9f")).toBe(
      "https://village.example.com/p/tok_9f",
    );
  });

  it("shortens the approval id and falls back when the snapshot option has no name", () => {
    expect(
      shortApprovalReference("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"),
    ).toBe("AAAAAAAA");
    expect(resolveOptionName({ customerName: "Patio" }, 1)).toBe("Patio");
    expect(resolveOptionName({ comparisonLabel: "Good" }, 1)).toBe("Good");
    expect(resolveOptionName({}, 2)).toBe("Option 3");
  });

  it("masks phone and email destinations", () => {
    expect(maskDestination("phone", "+14045550199")).toBe("+1••••••0199");
    expect(maskDestination("email", "jane@example.com")).toBe("j***@example.com");
  });
});
