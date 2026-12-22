import { describe, expect, it } from "vitest";

import { isPlaceholderEmail } from "@/lib/identity/placeholder-email";

describe("isPlaceholderEmail", () => {
  it("matches the no-account domain in any case", () => {
    expect(isPlaceholderEmail("owner+abc@noaccount.village.example.com")).toBe(true);
    expect(isPlaceholderEmail("Parent+1@NoAccount.Village.Example.com ")).toBe(true);
  });

  it("leaves real and empty addresses alone", () => {
    expect(isPlaceholderEmail("marcus@example.com")).toBe(false);
    expect(isPlaceholderEmail("noaccount.village.example.com@example.com")).toBe(false);
    expect(isPlaceholderEmail("")).toBe(false);
    expect(isPlaceholderEmail(null)).toBe(false);
  });
});
