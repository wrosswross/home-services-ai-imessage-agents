import { describe, expect, it } from "vitest";

import { villageContactCardUrl } from "@/lib/contact-card/contact-card-url";

describe("villageContactCardUrl", () => {
  it("points at the vCard for the sender with a card version", () => {
    const url = new URL(
      villageContactCardUrl("https://village-comms.example.com", "+14041000005"),
    );
    expect(url.pathname).toBe("/api/contact-card/Village.vcf");
    expect(url.searchParams.get("phone")).toBe("+14041000005");
    expect(url.searchParams.get("v")).toMatch(/^[0-9a-f]{12}$/);
  });

  it("gives every send the same URL while the card is unchanged", () => {
    expect(villageContactCardUrl("https://a.example.com", "+14041000005")).toBe(
      villageContactCardUrl("https://a.example.com", "+14041000005"),
    );
  });
});
