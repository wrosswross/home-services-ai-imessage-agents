// Internal wording is caught; a document link is not internal wording.
import { describe, expect, it } from "vitest";

import { checkCustomerText, checkOwnerText } from "@/lib/gateway/content-guard";

const ID = "3f2a1b4c-1111-4111-8111-111111111111";

describe("content guard", () => {
  it("catches a bare record id", () => {
    expect(checkCustomerText(`Booking ${ID} is set.`)).toEqual({ phrase: "uuid" });
  });

  it("leaves a quote or invoice link with a UUID token alone", () => {
    expect(checkOwnerText(`Here's the quote: https://village.example.com/quotes/${ID}`)).toBeNull();
    expect(checkCustomerText(`Forward this one: village.example.com/invoices/${ID}`)).toBeNull();
  });

  it("still catches internal wording next to a link", () => {
    expect(checkOwnerText(`Conversation focus: Sandra. https://village.example.com/quotes/${ID}`)).toEqual({
      phrase: "conversation focus",
    });
  });
});
