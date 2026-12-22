import { describe, it, expect } from "vitest";

import { buildReminderBodies } from "@/inngest/functions/payment-reminder";

describe("buildReminderBodies", () => {
  const base = {
    invoiceNumber: "INV-1001",
    payUrl: "https://village.example.com/invoices/tok-1",
    amount: "$75",
  };

  it("includes the payment URL in the first reminder email and SMS", () => {
    const copy = buildReminderBodies({ ...base, isFirst: true, isLast: false });
    expect(copy.subject).toContain("INV-1001");
    expect(copy.body).toContain(base.payUrl);
    expect(copy.smsBody).toContain(base.payUrl);
    expect(copy.smsBody).toContain("$75");
  });

  it("uses stronger language on the final reminder", () => {
    const copy = buildReminderBodies({ ...base, isFirst: false, isLast: true });
    expect(copy.subject).toContain("past due");
    expect(copy.body).toContain(base.payUrl);
    expect(copy.smsBody).toContain(base.payUrl);
  });

  it("opens every reminder with a greeting", () => {
    expect(buildReminderBodies({ ...base, isFirst: true, isLast: false }).body).toMatch(
      /^Hi, this is a friendly reminder/,
    );
    expect(buildReminderBodies({ ...base, isFirst: false, isLast: false }).body).toMatch(
      /^Hi, we're following up on your outstanding invoice INV-1001/,
    );
    expect(buildReminderBodies({ ...base, isFirst: false, isLast: true }).body).toMatch(
      /^Hi, your invoice INV-1001 for \$75 is now significantly past due\./,
    );
  });
});
