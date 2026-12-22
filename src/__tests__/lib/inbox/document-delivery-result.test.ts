import { describe, it, expect } from "vitest";

import { parseDocumentToolDelivery } from "@/lib/inbox/document-delivery-result";

describe("parseDocumentToolDelivery", () => {
  it("parses emailed delivery as accepted email sent", () => {
    const parsed = parseDocumentToolDelivery(
      [
        "OK: Quote delivered to the customer.",
        "Delivery: emailed to Walter",
        "Total: $299.00",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      accepted: true,
      channel: "email",
      status: "sent",
      errorReason: null,
      recipient: "Walter",
      amountCents: 29900,
    });
  });

  it("parses email queued as accepted queued", () => {
    const parsed = parseDocumentToolDelivery(
      "OK: Invoice delivered to the customer.\nDelivery: email queued (AgentMail pending)\nTotal: $40.00",
    );
    expect(parsed).toMatchObject({
      accepted: true,
      channel: "email",
      status: "queued",
    });
  });

  it("rejects header-only delivered copy without a Delivery line", () => {
    expect(parseDocumentToolDelivery("OK: Quote delivered to Walter.")).toBeNull();
  });

  it("marks NOT delivered as not accepted", () => {
    const parsed = parseDocumentToolDelivery(
      "FAILED: the quote was created but NOT delivered to the customer (no email or phone).",
    );
    expect(parsed?.accepted).toBe(false);
    expect(parsed?.status).toBe("failed");
  });
});
