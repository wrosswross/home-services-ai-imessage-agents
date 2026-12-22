import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDeliver = vi.hoisted(() => vi.fn());
const mockMark = vi.hoisted(() => vi.fn());
const mockSkip = vi.hoisted(() => vi.fn());
const mockEvent = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({ deliverCustomerSms: mockDeliver }));
vi.mock("@/lib/provider/public-write", () => ({
  markRenewalTextSent: mockMark,
  markRenewalTextSkipped: mockSkip,
}));
vi.mock("@/lib/renewals/renewal-events", () => ({ recordRenewalEvent: mockEvent }));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: mockQueryRaw } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));

import { sendDueRenewalTexts } from "@/lib/renewals/send-renewal-texts";

const TENANT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-12-01T15:00:00Z");

function raw(over: Record<string, unknown> = {}) {
  return {
    id: "r1",
    provider_profile_id: TENANT,
    agreement_id: "sa1",
    season_year: 2027,
    old_price_cents: 8500,
    new_price_cents: 8900,
    notice_at: new Date("2026-12-01T15:00:00Z"),
    notice_sent_at: null,
    remind_at: new Date("2027-02-08T15:00:00Z"),
    reminder_sent_at: null,
    respond_by: new Date("2027-02-16T04:59:59Z"),
    effective_from: new Date("2026-12-01T05:00:00Z"),
    first_visit_at: new Date("2027-03-02T14:00:00Z"),
    response: null,
    closed_at: null,
    agreement_status: "active",
    customer_id: "c1",
    customer_name: "Marcus Bell",
    customer_phone: "+14045550123",
    title: "Mowing every 2 weeks",
    service_name: "Mowing",
    business_name: "Ridgeline Lawn & Wash",
    first_name: "Avery",
    last_name: "R",
    timezone: "America/New_York",
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDeliver.mockResolvedValue({ ok: true, channel: "sms", messageId: "m1" });
  mockMark.mockResolvedValue(true);
  mockSkip.mockResolvedValue(true);
});

describe("sendDueRenewalTexts", () => {
  it("sends each due ask through the gateway as a plan renewal, then stamps it", async () => {
    mockQueryRaw.mockResolvedValueOnce([raw()]).mockResolvedValueOnce([]);
    const result = await sendDueRenewalTexts({ now: NOW });
    expect(result).toEqual({ asks: 1, reminders: 0, failed: 0, skipped: 0 });
    expect(mockDeliver).toHaveBeenCalledWith({
      tenantId: TENANT,
      phoneE164: "+14045550123",
      body: "Hi Marcus, it's Ridgeline Lawn & Wash. Your mowing every 2 weeks can start back Tue, Mar 2 at $89 a visit. Would you like us to keep your spot? Just let us know by Feb 15.",
      idempotencyKey: "plan-renewal:r1:notice",
      messageType: "planRenewals",
      customerId: "c1",
    });
    expect(mockMark).toHaveBeenCalledWith({
      tenantId: TENANT,
      renewalId: "r1",
      which: "notice",
      at: NOW,
      messageId: "m1",
    });
    // The ask goes into the customer's history.
    expect(mockEvent).toHaveBeenCalledWith(
      expect.objectContaining({ renewalId: "r1", moment: "ask_sent", messageId: "m1" }),
    );
  });

  it("sends the one reminder only from the reminder query, worded as drawn", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([raw({ id: "r2", customer_name: "Rob Hale", notice_sent_at: new Date() })]);
    const result = await sendDueRenewalTexts({ now: new Date("2027-02-08T15:00:00Z") });
    expect(result).toEqual({ asks: 0, reminders: 1, failed: 0, skipped: 0 });
    expect(mockDeliver.mock.calls[0]![0]).toMatchObject({
      // The price changed, so the reminder names it (a yes re-authorizes a card).
      body: "Hi Rob, it's Ridgeline Lawn & Wash again. Would you like us to keep your Tuesday mowing spot this season at $89 a visit? Just let us know by Feb 15.",
      idempotencyKey: "plan-renewal:r2:reminder",
    });
    expect(mockMark.mock.calls[0]![0]).toMatchObject({ which: "reminder" });
    // The reminder query only takes customers who were asked and haven't answered.
    const sql = mockQueryRaw.mock.calls[1]![0].sql as string;
    expect(sql).toContain("r.response IS NULL");
    expect(sql).toContain("r.notice_sent_at IS NOT NULL");
    expect(sql).toContain("r.reminder_sent_at IS NULL");
    expect(sql).toContain("r.reminder_skipped_reason IS NULL");
  });

  it("stamps a STOP or no-consent refusal as skipped for good, never as sent", async () => {
    mockQueryRaw.mockResolvedValueOnce([raw()]).mockResolvedValueOnce([]);
    mockDeliver.mockResolvedValue({ ok: false, reason: "sms_suppressed" });
    const result = await sendDueRenewalTexts({ now: NOW });
    expect(result).toEqual({ asks: 0, reminders: 0, failed: 0, skipped: 1 });
    expect(mockMark).not.toHaveBeenCalled();
    expect(mockSkip).toHaveBeenCalledWith({
      tenantId: TENANT,
      renewalId: "r1",
      which: "notice",
      reason: "sms_suppressed",
    });
    // The next sweep's query leaves skipped asks out.
    expect(mockQueryRaw.mock.calls[0]![0].sql).toContain("r.notice_skipped_reason IS NULL");
  });

  it("leaves a passing delivery failure to be tried again", async () => {
    mockQueryRaw.mockResolvedValueOnce([raw()]).mockResolvedValueOnce([]);
    mockDeliver.mockResolvedValue({ ok: false, reason: "sms_send_failed" });
    const result = await sendDueRenewalTexts({ now: NOW });
    expect(result).toEqual({ asks: 0, reminders: 0, failed: 1, skipped: 0 });
    expect(mockSkip).not.toHaveBeenCalled();
    expect(mockMark).not.toHaveBeenCalled();
  });

  it("skips a customer with no phone", async () => {
    mockQueryRaw.mockResolvedValueOnce([raw({ customer_phone: null })]).mockResolvedValueOnce([]);
    expect(await sendDueRenewalTexts({ now: NOW })).toEqual({ asks: 0, reminders: 0, failed: 0, skipped: 1 });
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockSkip).toHaveBeenCalledWith(expect.objectContaining({ reason: "no_phone" }));
  });

  it("limits the started event to its own business and renewals and leaves reminders to the sweep", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    await sendDueRenewalTexts({
      now: NOW,
      scope: { providerProfileId: TENANT, ids: ["11111111-1111-4111-8111-111111111111"] },
      includeReminders: false,
    });
    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const values = mockQueryRaw.mock.calls[0]![0].values;
    expect(values).toContain("11111111-1111-4111-8111-111111111111");
    expect(values).toContain(TENANT);
  });

  it("never breaks the sweep when the renewal tables can't be read", async () => {
    mockQueryRaw.mockRejectedValue(new Error('relation "public.service_agreement_renewals" does not exist'));
    expect(await sendDueRenewalTexts({ now: NOW })).toEqual({ asks: 0, reminders: 0, failed: 0, skipped: 0 });
  });
});
