import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { COMMS_INTERNAL_SECRET: "s".repeat(40), VILLAGE_APP_URL: "https://village.test" },
}));

import { requestPlanCardLink } from "@/lib/village/card-link-client";
import {
  computeVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/lib/village/body-hmac";

const fetchMock = vi.fn();

describe("requestPlanCardLink", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("signs the body and returns Village's link and text", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          available: true,
          url: "https://village.test/save-card/tok.sig",
          smsBody: "Shine Pros: ... https://village.test/save-card/tok.sig",
          cardRequired: true,
        }),
        { status: 200 },
      ),
    );
    const result = await requestPlanCardLink({
      providerProfileId: "22222222-2222-4222-8222-222222222222",
      serviceAgreementId: "33333333-3333-4333-8333-333333333333",
    });
    expect(result).toEqual({
      ok: true,
      available: true,
      url: "https://village.test/save-card/tok.sig",
      smsBody: "Shine Pros: ... https://village.test/save-card/tok.sig",
      cardRequired: true,
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://village.test/api/internal/comms/card-links");
    const headers = init.headers as Record<string, string>;
    expect(headers[VILLAGE_SIGNATURE_HEADER]).toBe(
      computeVillageBodyHmac("s".repeat(40), headers[VILLAGE_TIMESTAMP_HEADER]!, init.body),
    );
  });

  it("passes Village's refusal through and fails soft when Village is down", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ available: false, reason: "not_available", message: "Not on." }),
        { status: 200 },
      ),
    );
    expect(
      await requestPlanCardLink({ providerProfileId: "p", serviceAgreementId: "a" }),
    ).toEqual({ ok: true, available: false, reason: "not_available", message: "Not on." });

    fetchMock.mockRejectedValueOnce(new Error("ECONNRESET"));
    const down = await requestPlanCardLink({ providerProfileId: "p", serviceAgreementId: "a" });
    expect(down.ok).toBe(false);

    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    const missing = await requestPlanCardLink({ providerProfileId: "p", serviceAgreementId: "a" });
    expect(missing.ok).toBe(false);
  });
});
