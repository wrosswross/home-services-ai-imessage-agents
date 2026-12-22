import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import { GET } from "@/app/api/contact-card/Village.vcf/route";

describe("GET /api/contact-card/Village.vcf", () => {
  it("returns a downloadable vCard for the sending number", async () => {
    const response = GET(
      new NextRequest(
        "https://village-comms.example.com/api/contact-card/Village.vcf?phone=%2B14041000005",
      ),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/vcard");
    const text = await response.text();
    expect(text).toContain("TEL;TYPE=CELL:+14041000005");
    // Without N, iOS has no initials to fall back on and draws a blank circle.
    expect(text).toContain("\r\nN:;Village;;;\r\n");
  });

  it("carries the Village logo as a folded PHOTO so saved contacts are not a gray placeholder", async () => {
    const response = GET(
      new NextRequest(
        "https://village-comms.example.com/api/contact-card/Village.vcf?phone=%2B14041000005",
      ),
    );
    const text = await response.text();
    expect(text).toContain("PHOTO;ENCODING=b;TYPE=JPEG:");
    for (const line of text.split("\r\n"))
      expect(line.length).toBeLessThanOrEqual(75);
    // Folded lines rejoin into a JPEG (starts with FF D8).
    const unfolded = text.replace(/\r\n /g, "");
    const b64 =
      /PHOTO;ENCODING=b;TYPE=JPEG:([A-Za-z0-9+/=]+)/.exec(unfolded)?.[1] ?? "";
    expect(Buffer.from(b64, "base64").subarray(0, 2).toString("hex")).toBe(
      "ffd8",
    );
  });

  it("rejects an invalid phone instead of emitting malformed vCard data", () => {
    const response = GET(
      new NextRequest(
        "https://village-comms.example.com/api/contact-card/Village.vcf?phone=invalid",
      ),
    );

    expect(response.status).toBe(400);
  });
});
