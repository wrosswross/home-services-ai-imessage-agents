// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  computeVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/records/lib/jobs/internal-hmac";

vi.mock("server-only", () => ({}));
vi.mock("@/records/lib/jobs/internal-secret", () => ({
  getVillageCommsSharedSecret: () => "s".repeat(32),
}));
const startPlanCardStep = vi.fn();
vi.mock("@/records/lib/autopay/card-step", () => ({
  startPlanCardStep: (...a: unknown[]) => startPlanCardStep(...a),
}));

const PROVIDER_ID = "22222222-2222-4222-8222-222222222222";
const AGREEMENT_ID = "33333333-3333-4333-8333-333333333333";

function signed(body: unknown, secret = "s".repeat(32)) {
  const raw = JSON.stringify(body);
  const ts = String(Date.now());
  return new Request("https://village.example.com/api/internal/comms/card-links", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VILLAGE_TIMESTAMP_HEADER]: ts,
      [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac(secret, ts, raw),
    },
    body: raw,
  }) as never;
}

async function post(req: never) {
  const { POST } = await import("@/app/api/internal/comms/card-links/route");
  return POST(req);
}

describe("POST /api/internal/comms/card-links", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    startPlanCardStep.mockResolvedValue({
      ok: true,
      token: "tok.sig",
      url: "https://village.example.com/save-card/tok.sig",
      serviceAgreementId: AGREEMENT_ID,
      cardRequired: false,
      expiresAt: new Date("2026-12-27T00:00:00.000Z"),
      businessName: "Smith Lawn Care",
      planName: "Weekly mowing",
    });
  });

  it("returns the card link for the tenant's plan, as a texted link", async () => {
    const res = await post(
      signed({ providerProfileId: PROVIDER_ID, serviceAgreementId: AGREEMENT_ID }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      available: true,
      url: "https://village.example.com/save-card/tok.sig",
      expiresAt: "2026-12-27T00:00:00.000Z",
      cardRequired: false,
      smsBody:
        "Smith Lawn Care: to pay for your Weekly mowing plan automatically after each visit, " +
        "you can save a card here: https://village.example.com/save-card/tok.sig",
    });
    expect(startPlanCardStep).toHaveBeenCalledWith({
      providerProfileId: PROVIDER_ID,
      serviceAgreementId: AGREEMENT_ID,
      channel: "card_page",
    });
  });

  it("rejects a bad signature and bad input", async () => {
    const bad = await post(
      signed({ providerProfileId: PROVIDER_ID, serviceAgreementId: AGREEMENT_ID }, "t".repeat(32)),
    );
    expect(bad.status).toBe(401);
    const invalid = await post(signed({ providerProfileId: "nope" }));
    expect(invalid.status).toBe(400);
    expect(startPlanCardStep).not.toHaveBeenCalled();
  });

  it("says why there is no link, and 404s a plan that isn't the tenant's", async () => {
    // Rollout off: a Pro owner is told it isn't on in Village yet, not to upgrade.
    startPlanCardStep.mockResolvedValueOnce({ ok: false, reason: "not_rolled_out" });
    const off = await post(
      signed({ providerProfileId: PROVIDER_ID, serviceAgreementId: AGREEMENT_ID }),
    );
    expect(await off.json()).toMatchObject({
      available: false,
      reason: "not_rolled_out",
      message: "Automatic card payments aren't turned on in Village yet.",
    });
    startPlanCardStep.mockResolvedValueOnce({ ok: false, reason: "not_on_plan" });
    const free = await post(
      signed({ providerProfileId: PROVIDER_ID, serviceAgreementId: AGREEMENT_ID }),
    );
    expect(await free.json()).toMatchObject({
      message: "Automatic card payments come with Lite and Pro.",
    });

    startPlanCardStep.mockResolvedValueOnce({ ok: false, reason: "plan_not_found" });
    const missing = await post(
      signed({ providerProfileId: PROVIDER_ID, serviceAgreementId: AGREEMENT_ID }),
    );
    expect(missing.status).toBe(404);
  });
});
