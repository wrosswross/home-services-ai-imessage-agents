import { describe, expect, it, vi, beforeEach } from "vitest";

const mockLockStandingPlan = vi.hoisted(() => vi.fn());
const mockResolveImplied = vi.hoisted(() => vi.fn());
const mockRequestCardLink = vi.hoisted(() => vi.fn());
const mockDeliverSms = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/public-write", () => ({
  lockStandingPlan: mockLockStandingPlan,
}));
vi.mock("@/lib/inbox/resolve-implied-customer", () => ({
  resolveImpliedCustomerName: mockResolveImplied,
}));
vi.mock("@/lib/village/card-link-client", () => ({
  requestPlanCardLink: mockRequestCardLink,
}));
vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverSms,
}));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

import {
  lockStandingPlan,
  lockStandingPlanWithAutopay,
} from "@/lib/tools/provider/lock-standing-plan";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

type WithHandler = { handler: (i: unknown, o: unknown) => Promise<unknown> };
const plainHandler = (lockStandingPlan as unknown as WithHandler).handler;
// Most cases run with autopay live; the gate itself is covered below.
const handler = (lockStandingPlanWithAutopay as unknown as WithHandler).handler;

function resultText(result: unknown): string {
  return normalizeToolHandlerResult(result).text;
}

describe("lockStandingPlan tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockResolveImplied.mockResolvedValue({
      status: "named",
      name: "Karen Williams",
    });
    mockLockStandingPlan.mockResolvedValue({
      agreementId: "agr-1",
      bookingId: "book-1",
      customerId: "cust-1",
      customerPhone: "+14045550123",
      firstStartLabel: "2026-09-14T09:00:00Z",
      weekdayLabel: "Monday",
      windowLabel: "9am-11:30am",
    });
  });

  it("locks a Monday 9 to 11:30 plan after a named customer resolves", async function lockPlan() {
    const text = resultText(
      await handler(
        {
          customerName: "Karen Williams",
          dayOfWeek: 1,
          startHour: 9,
          endHour: 11,
          endMinute: 30,
          months: 6,
        },
        {},
      ),
    );
    expect(mockLockStandingPlan).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      customerName: "Karen Williams",
      dayOfWeek: 1,
      startMinuteOfDay: 9 * 60,
      endMinuteOfDay: 11 * 60 + 30,
      months: 6,
      priceCents: 29900,
      serviceName: "House wash",
    });
    expect(text).toMatch(/^OK:/);
    expect(text).toContain("Karen Williams");
    expect(text).toContain("agr-1");
  });

  it("asks for a window when end is not after start", async function rejectsInvertedWindow() {
    const text = resultText(
      await handler(
        {
          customerName: "Karen",
          dayOfWeek: 1,
          startHour: 11,
          endHour: 9,
          months: 6,
        },
        {},
      ),
    );
    expect(mockLockStandingPlan).not.toHaveBeenCalled();
    expect(text).toMatch(/end time must be after/i);
  });

  const planInput = {
    customerName: "Karen Williams",
    dayOfWeek: 1,
    startHour: 9,
    endHour: 11,
    endMinute: 30,
    months: 6,
  };

  it("sends no card link unless the provider asked for autopay", async function noCardLink() {
    await handler(planInput, {});
    expect(mockRequestCardLink).not.toHaveBeenCalled();
    expect(mockDeliverSms).not.toHaveBeenCalled();
  });

  it("texts Village's card link for the new plan when autopay is requested", async function cardLink() {
    mockRequestCardLink.mockResolvedValue({
      ok: true,
      available: true,
      url: "https://village.example.com/save-card/tok.sig",
      smsBody:
        "Shine Pros: to pay for your House wash standing plan automatically after each visit, " +
        "you can save a card here: https://village.example.com/save-card/tok.sig",
      cardRequired: false,
    });
    mockDeliverSms.mockResolvedValue({
      ok: true,
      channel: "sms",
      messageId: "m-1",
    });

    const text = resultText(
      await handler({ ...planInput, autopayRequested: true }, {}),
    );

    expect(mockRequestCardLink).toHaveBeenCalledWith({
      providerProfileId: "tenant-A",
      serviceAgreementId: "agr-1",
    });
    expect(mockDeliverSms).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      phoneE164: "+14045550123",
      body: expect.stringContaining(
        "https://village.example.com/save-card/tok.sig",
      ),
      idempotencyKey: "autopay-card-link:agr-1",
      messageType: "agreementNotices",
      customerId: "cust-1",
    });
    expect(text).toMatch(/^OK:/);
    expect(text).toContain("Card link texted to Karen Williams");
  });

  it("tells the provider why no link went out, and still locks the plan", async function noLink() {
    mockRequestCardLink.mockResolvedValue({
      ok: true,
      available: false,
      reason: "no_connected_account",
      message:
        "The owner needs to finish Stripe setup before customers can save a card.",
    });
    const text = resultText(
      await handler({ ...planInput, autopayRequested: true }, {}),
    );
    expect(mockLockStandingPlan).toHaveBeenCalled();
    expect(mockDeliverSms).not.toHaveBeenCalled();
    expect(text).toContain("finish Stripe setup");
  });

  it("gives the provider the link when the customer has no mobile number", async function noPhone() {
    mockLockStandingPlan.mockResolvedValueOnce({
      agreementId: "agr-1",
      bookingId: "book-1",
      customerId: "cust-1",
      customerPhone: null,
      firstStartLabel: "2026-09-14T09:00:00Z",
      weekdayLabel: "Monday",
      windowLabel: "9am-11:30am",
    });
    mockRequestCardLink.mockResolvedValue({
      ok: true,
      available: true,
      url: "https://village.example.com/save-card/tok.sig",
      smsBody: "x",
      cardRequired: false,
    });
    const text = resultText(
      await handler({ ...planInput, autopayRequested: true }, {}),
    );
    expect(mockDeliverSms).not.toHaveBeenCalled();
    expect(text).toContain("no mobile number");
    expect(text).toContain("https://village.example.com/save-card/tok.sig");
  });

  it("without autopay live, the tool has no card-link option and never sends one", async function gated() {
    const shape = (
      lockStandingPlan as unknown as {
        parameters: { shape: Record<string, unknown> };
      }
    ).parameters.shape;
    expect(Object.keys(shape)).not.toContain("autopayRequested");
    expect(
      (lockStandingPlan as unknown as { description: string }).description,
    ).not.toMatch(/autopay|card/i);
    await plainHandler({ ...planInput, autopayRequested: true }, {});
    expect(mockRequestCardLink).not.toHaveBeenCalled();
    expect(mockDeliverSms).not.toHaveBeenCalled();
  });
});
