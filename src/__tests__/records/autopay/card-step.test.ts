import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const agreementFindFirst = vi.fn();
const createCardLink = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: { serviceAgreement: { findFirst: (...a: unknown[]) => agreementFindFirst(...a) } },
}));
vi.mock("@/records/lib/autopay/create-card-link", () => ({
  createCardLink: (...a: unknown[]) => createCardLink(...a),
}));

import { startPlanCardStep } from "@/records/lib/autopay/card-step";

const PROVIDER_ID = "22222222-2222-4222-8222-222222222222";
const CUSTOMER_ID = "11111111-1111-4111-8111-111111111111";
const AGREEMENT_ID = "33333333-3333-4333-8333-333333333333";
const EXPIRES = new Date("2026-12-27T00:00:00.000Z");

describe("startPlanCardStep", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agreementFindFirst.mockResolvedValue({
      id: AGREEMENT_ID,
      customerId: CUSTOMER_ID,
      cardRequired: true,
      title: null,
      providerService: { name: "Weekly mowing" },
      providerProfile: { businessName: "Smith Lawn Care", user: { firstName: "J", lastName: "S" } },
    });
    createCardLink.mockResolvedValue({
      ok: true,
      url: "https://village.example.com/save-card/tok.sig",
      token: "tok.sig",
      serviceAgreementId: AGREEMENT_ID,
      expiresAt: EXPIRES,
    });
  });
  afterEach(() => vi.unstubAllEnvs());

  it("mints a link for the plan's own customer, with the channel, scoped to the provider", async () => {
    const result = await startPlanCardStep({
      providerProfileId: PROVIDER_ID,
      serviceAgreementId: AGREEMENT_ID,
      channel: "in_person",
    });
    expect(result).toEqual({
      ok: true,
      token: "tok.sig",
      url: "https://village.example.com/save-card/tok.sig",
      serviceAgreementId: AGREEMENT_ID,
      cardRequired: true,
      expiresAt: EXPIRES,
      businessName: "Smith Lawn Care",
      planName: "Weekly mowing",
    });
    expect(agreementFindFirst.mock.calls[0]![0].where).toEqual({
      id: AGREEMENT_ID,
      providerProfileId: PROVIDER_ID,
    });
    expect(createCardLink).toHaveBeenCalledWith(CUSTOMER_ID, AGREEMENT_ID, {
      channel: "in_person",
      providerProfileId: PROVIDER_ID,
    });
  });

  it("refuses another provider's plan without minting anything", async () => {
    agreementFindFirst.mockResolvedValueOnce(null);
    expect(
      await startPlanCardStep({
        providerProfileId: PROVIDER_ID,
        serviceAgreementId: AGREEMENT_ID,
        channel: "quote_acceptance",
      }),
    ).toEqual({ ok: false, reason: "plan_not_found" });
    expect(createCardLink).not.toHaveBeenCalled();
  });

  it("passes the link's refusal through", async () => {
    createCardLink.mockResolvedValueOnce({ ok: false, reason: "not_on_plan" });
    expect(
      await startPlanCardStep({
        providerProfileId: PROVIDER_ID,
        serviceAgreementId: AGREEMENT_ID,
        channel: "card_page",
      }),
    ).toEqual({ ok: false, reason: "not_on_plan" });
  });
});
