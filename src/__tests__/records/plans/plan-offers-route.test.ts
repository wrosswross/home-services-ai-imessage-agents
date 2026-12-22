import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

const prepare = vi.hoisted(() => vi.fn());
vi.mock("@/records/lib/plans/plan-offer-after-job", () => ({ preparePlanOfferAfterJob: prepare }));
vi.mock("@/records/lib/jobs/internal-secret", () => ({
  getVillageCommsSharedSecret: () => "s".repeat(40),
}));

import { POST } from "@/app/api/internal/comms/plan-offers/route";
import { VILLAGE_SIGNATURE_HEADER, VILLAGE_TIMESTAMP_HEADER } from "@/records/lib/jobs/internal-hmac";

describe("POST /api/internal/comms/plan-offers", () => {
  it("refuses an unsigned or badly signed request", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/internal/comms/plan-offers", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [VILLAGE_TIMESTAMP_HEADER]: String(Math.floor(Date.now() / 1000)),
          [VILLAGE_SIGNATURE_HEADER]: "0".repeat(64),
        },
        body: JSON.stringify({
          providerProfileId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          bookingId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(prepare).not.toHaveBeenCalled();
  });
});
