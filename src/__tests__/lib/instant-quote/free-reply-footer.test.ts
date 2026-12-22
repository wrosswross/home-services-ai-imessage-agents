import { describe, expect, it } from "vitest";

import { customerFirstName, freeReplyFooter } from "@/lib/instant-quote/free-reply-footer";
import { SUPPORTED_LANGUAGES } from "@/lib/locale/types";

describe("freeReplyFooter", () => {
  it("counts the reply while slots are left", () => {
    expect(freeReplyFooter({ used: 1, cap: 5, overCap: false, customerFirstName: "Dana" })).toBe(
      "That's 1 of your 5 free agent replies this month.",
    );
    expect(freeReplyFooter({ used: 4, cap: 5, overCap: false, customerFirstName: "Dana" })).toBe(
      "That's 4 of your 5 free agent replies this month.",
    );
  });

  it("marks the 5th as the last one", () => {
    expect(freeReplyFooter({ used: 5, cap: 5, overCap: false, customerFirstName: "Dana" })).toBe(
      "That was your last free agent reply this month. Lite answers every lead.",
    );
  });

  it("says the customer was not texted once the month is full", () => {
    expect(freeReplyFooter({ used: 5, cap: 5, overCap: true, customerFirstName: "Dana" })).toBe(
      "You've used your 5 free agent replies this month, so I didn't text Dana back. Lite answers every lead.",
    );
  });

  it("falls back to a pronoun when there is no customer name", () => {
    expect(freeReplyFooter({ used: 5, cap: 5, overCap: true, customerFirstName: null })).toBe(
      "You've used your 5 free agent replies this month, so I didn't text them back. Lite answers every lead.",
    );
  });

  it("has no line for Lite, Pro and beta", () => {
    expect(
      freeReplyFooter({ used: 3, cap: 5, overCap: false, unlimited: true, customerFirstName: "Dana" }),
    ).toBeNull();
    expect(
      freeReplyFooter({ used: 5, cap: 5, overCap: true, unlimited: true, customerFirstName: "Dana" }),
    ).toBeNull();
  });

  it("has every line in every supported language, without em dashes", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      const lines = [
        freeReplyFooter({ used: 2, cap: 5, overCap: false, customerFirstName: "Dana", language }),
        freeReplyFooter({ used: 5, cap: 5, overCap: false, customerFirstName: "Dana", language }),
        freeReplyFooter({ used: 5, cap: 5, overCap: true, customerFirstName: "Dana", language }),
        freeReplyFooter({ used: 5, cap: 5, overCap: true, customerFirstName: null, language }),
      ];
      for (const line of lines) {
        expect(line).toBeTruthy();
        expect(line).not.toContain("—");
        expect(line).not.toMatch(/\{\w+\}/);
      }
      expect(lines[0]).toContain("2");
      expect(lines[2]).toContain("Dana");
    }
    expect(freeReplyFooter({ used: 2, cap: 5, overCap: false, language: "es" })).toBe(
      "Llevas 2 de tus 5 respuestas gratis del agente este mes.",
    );
  });
});

describe("customerFirstName", () => {
  it("takes the first word and skips the placeholder name", () => {
    expect(customerFirstName("Dana Lee")).toBe("Dana");
    expect(customerFirstName("  Sam  ")).toBe("Sam");
    expect(customerFirstName("A homeowner")).toBeNull();
    expect(customerFirstName("")).toBeNull();
  });
});
