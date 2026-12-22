import { describe, expect, it } from "vitest";

import { textSafeFirstName } from "@/records/lib/instant-quote/text-safe-name";

describe("textSafeFirstName", () => {
  it("keeps real first names, accents and all", () => {
    for (const name of ["Jake", "Mary Ann", "O'Neil", "Jean-Luc", "José", "Наталья"]) {
      expect(textSafeFirstName(name)).toBe(name);
    }
  });

  it("drops anything that could turn Village's text into someone else's message", () => {
    for (const name of [
      "village-login.example.com",
      "http://x.co",
      "Call 4045550142",
      "me@example.com",
      "Jake. Your account is locked",
      "a".repeat(31),
      "",
    ]) {
      expect(textSafeFirstName(name)).toBe("");
    }
  });
});
