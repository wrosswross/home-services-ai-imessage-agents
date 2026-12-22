import { describe, expect, it } from "vitest";

import { applyReplacements, buildReplacements } from "../../../scripts/rebrand.mjs";

const current = {
  brand: "Village",
  assistant: "Vinny",
  domain: "village.example.com",
  founderFirst: "Avery",
  founderLast: "Hollis",
};
const next = { brand: "Acme", assistant: "Ava", domain: "acme.example.org", founderFirst: "Jordan", founderLast: "Reed" };

const rebrand = (text: string): string => applyReplacements(text, buildReplacements(current, next));

describe("rebrand", () => {
  it("renames the brand and the assistant in each casing", () => {
    expect(rebrand("Village villageOwnerBaseUrl VILLAGE_APP_URL")).toBe("Acme acmeOwnerBaseUrl ACME_APP_URL");
    expect(rebrand("Vinny vinny_task VINNY")).toBe("Ava ava_task AVA");
  });

  it("renames the founder the assistant introduces", () => {
    expect(rebrand("Meet Avery Hollis. Avery's going to text you.")).toBe("Meet Jordan Reed. Jordan's going to text you.");
  });

  it("replaces the whole domain before the brand word inside it", () => {
    expect(rebrand("https://mail.village.example.com/q/1")).toBe("https://mail.acme.example.org/q/1");
    expect(rebrand("Replies@Mail.Village.Example.com")).toBe("Replies@Mail.acme.example.org");
  });

  it("keeps the backslash escapes of a domain written inside a regular expression", () => {
    expect(rebrand(String.raw`/village\.example\.com\/reviews/`)).toBe(String.raw`/acme\.example\.org\/reviews/`);
  });
});
