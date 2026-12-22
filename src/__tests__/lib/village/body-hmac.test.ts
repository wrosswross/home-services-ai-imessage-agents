import { describe, expect, it } from "vitest";

import {
  buildVillageBodyHmacHeaders,
  computeVillageBodyHmac,
  verifyVillageBodyHmac,
  VILLAGE_HMAC_MAX_SKEW_MS,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/lib/village/body-hmac";

const SECRET = "s".repeat(32);

describe("village body HMAC", () => {
  it("signs timestamp.rawBody and verifies within the replay window", () => {
    const rawBody = JSON.stringify({ requestId: "r1" });
    const now = 1_700_000_000_000;
    const headers = buildVillageBodyHmacHeaders(SECRET, rawBody, now);

    expect(headers[VILLAGE_TIMESTAMP_HEADER]).toBe(String(now));
    expect(headers[VILLAGE_SIGNATURE_HEADER]).toBe(
      computeVillageBodyHmac(SECRET, String(now), rawBody),
    );
    expect(
      verifyVillageBodyHmac({
        secret: SECRET,
        timestamp: headers[VILLAGE_TIMESTAMP_HEADER] ?? null,
        signature: headers[VILLAGE_SIGNATURE_HEADER] ?? null,
        rawBody,
        now,
      }),
    ).toBe(true);
  });

  it("rejects a stale timestamp and a wrong signature", () => {
    const rawBody = "{}";
    const now = 1_700_000_000_000;
    const headers = buildVillageBodyHmacHeaders(SECRET, rawBody, now);

    expect(
      verifyVillageBodyHmac({
        secret: SECRET,
        timestamp: headers[VILLAGE_TIMESTAMP_HEADER] ?? null,
        signature: headers[VILLAGE_SIGNATURE_HEADER] ?? null,
        rawBody,
        now: now + VILLAGE_HMAC_MAX_SKEW_MS + 1,
      }),
    ).toBe(false);
    expect(
      verifyVillageBodyHmac({
        secret: SECRET,
        timestamp: headers[VILLAGE_TIMESTAMP_HEADER] ?? null,
        signature: "ab",
        rawBody,
        now,
      }),
    ).toBe(false);
  });
});
