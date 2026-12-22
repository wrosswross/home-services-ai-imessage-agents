import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindUnique = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: {
      findUnique: mockFindUnique,
      create: mockCreate,
      update: mockUpdate,
    },
  },
}));

vi.mock("@/lib/settings/change-log", () => ({
  recordSettingsChange: vi.fn().mockResolvedValue(undefined),
}));

import { applyProviderPreferencesPatch } from "@/lib/provider/apply-preferences-patch";

const TENANT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

type StoredRow = {
  preferredLanguage: string | null;
  proactiveEnabled: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  quietHoursTimezone: string | null;
  toolPolicy: unknown;
  channelPolicy: unknown;
};

function makeRow(overrides: Partial<StoredRow> = {}): StoredRow {
  return {
    preferredLanguage: null,
    proactiveEnabled: true,
    quietHoursStart: null,
    quietHoursEnd: null,
    quietHoursTimezone: null,
    toolPolicy: {},
    channelPolicy: {},
    ...overrides,
  };
}

let stored: StoredRow;

function writtenChannelPolicy(): Record<string, unknown> {
  const call = mockUpdate.mock.calls[0] as
    | [{ data: { channelPolicy: Record<string, unknown> } }]
    | undefined;
  if (!call) throw new Error("providerPreferences.update was not called");
  return call[0].data.channelPolicy;
}

beforeEach(() => {
  vi.clearAllMocks();
  stored = makeRow();
  mockFindUnique.mockImplementation(async () => stored);
  mockUpdate.mockImplementation(
    async ({ data }: { data: Partial<StoredRow> }) => {
      stored = { ...stored, ...data };
      return stored;
    },
  );
});

describe("applyProviderPreferencesPatch", () => {
  it("does not write autoSendAfterJob when toggling customerCommunication.reviewRequests", async () => {
    stored = makeRow({
      channelPolicy: {
        reviews: { enabled: false, autoSendAfterJob: false, delayMinutes: 30 },
      },
    });

    const view = await applyProviderPreferencesPatch(TENANT_ID, {
      customerCommunication: { reviewRequests: true },
    });

    const channelPolicy = writtenChannelPolicy();
    const reviews = channelPolicy.reviews as Record<string, unknown>;
    expect(reviews.enabled).toBe(true);
    expect(reviews.autoSendAfterJob).toBe(false);
    expect(reviews.delayMinutes).toBe(30);
    expect(view.reviews.autoSendAfterJob).toBe(false);
    expect(
      view.customerCommunication.controls.find(
        (control) => control.id === "reviewRequests",
      )?.enabled,
    ).toBe(true);
  });

  it("does not turn autoSendAfterJob off when disabling reviewRequests", async () => {
    stored = makeRow({
      channelPolicy: {
        reviews: { enabled: true, autoSendAfterJob: true, delayMinutes: 15 },
        customerCommunication: { reviewRequests: true },
      },
    });

    await applyProviderPreferencesPatch(TENANT_ID, {
      customerCommunication: { reviewRequests: false },
    });

    const reviews = writtenChannelPolicy().reviews as Record<string, unknown>;
    expect(reviews.enabled).toBe(false);
    expect(reviews.autoSendAfterJob).toBe(true);
  });

  it("leaves autoSendAfterJob unset (default on) when enabling reviewRequests on a bare reviews object", async () => {
    const view = await applyProviderPreferencesPatch(TENANT_ID, {
      customerCommunication: { reviewRequests: true },
    });

    const reviews = writtenChannelPolicy().reviews as Record<string, unknown>;
    expect(reviews).toEqual({ enabled: true });
    expect(reviews).not.toHaveProperty("autoSendAfterJob");
    // Asymmetry: the send gate is now on, the invoice checkbox still defaults on.
    expect(view.reviews.autoSendAfterJob).toBe(true);
    expect(
      view.customerCommunication.controls.find(
        (control) => control.id === "reviewRequests",
      )?.enabled,
    ).toBe(true);
  });

  it("the email Review requests switch writes the same setting as the Settings matrix", async () => {
    stored = makeRow({ channelPolicy: { reviews: { autoSendAfterJob: true } } });
    const view = await applyProviderPreferencesPatch(TENANT_ID, {
      capabilities: [{ id: "review_requests", enabled: false }],
    });
    const written = writtenChannelPolicy();
    expect(written.customerCommunication).toMatchObject({ reviewRequests: false });
    expect(written.reviews).toMatchObject({ enabled: false, autoSendAfterJob: true });
    expect(
      view.customerCommunication.controls.find((control) => control.id === "reviewRequests")
        ?.enabled,
    ).toBe(false);
    expect(view.capabilities.find((cap) => cap.id === "review_requests")?.enabled).toBe(false);
  });

  it("shows review requests on in every view when nothing is stored", async () => {
    stored = makeRow({ channelPolicy: {} });
    const view = await applyProviderPreferencesPatch(TENANT_ID, { proactiveEnabled: true });
    expect(view.capabilities.find((cap) => cap.id === "review_requests")?.enabled).toBe(true);
    expect(
      view.customerCommunication.controls.find((control) => control.id === "reviewRequests")
        ?.enabled,
    ).toBe(true);
    expect(view.reviews.autoSendAfterJob).toBe(true);
  });

  it("round-trips a saved 120-minute after_paid delay without rewriting it to 15", async () => {
    const view = await applyProviderPreferencesPatch(TENANT_ID, {
      reviews: { delayMinutes: 120, delayAnchor: "after_paid" },
    });

    const reviews = writtenChannelPolicy().reviews as Record<string, unknown>;
    expect(reviews.delayMinutes).toBe(120);
    expect(reviews.delayAnchor).toBe("after_paid");
    expect(view.reviews.delayMinutes).toBe(120);
    expect(view.reviews.delayAnchor).toBe("after_paid");
  });

  it("stamps delayAnchor after_paid when only delayMinutes is patched", async () => {
    const view = await applyProviderPreferencesPatch(TENANT_ID, {
      reviews: { delayMinutes: 45 },
    });

    const reviews = writtenChannelPolicy().reviews as Record<string, unknown>;
    expect(reviews.delayMinutes).toBe(45);
    expect(reviews.delayAnchor).toBe("after_paid");
    expect(view.reviews.delayMinutes).toBe(45);
    expect(view.reviews.delayAnchor).toBe("after_paid");
  });

  it("dual-writes quote follow-ups from the Email capability toggle", async () => {
    stored = makeRow({
      channelPolicy: { email: { outboundEnabled: true, quoteFollowUps: false } },
    });

    await applyProviderPreferencesPatch(TENANT_ID, {
      capabilities: [{ id: "quote_follow_ups", enabled: true }],
    });

    const channelPolicy = writtenChannelPolicy();
    expect(channelPolicy.email).toMatchObject({ quoteFollowUps: true });
    expect(channelPolicy.customerCommunication).toMatchObject({
      quoteFollowUps: true,
    });
  });

  it("does not write customerCommunication.paymentReminders from the Email capability toggle", async () => {
    stored = makeRow({
      channelPolicy: {
        email: { outboundEnabled: true, paymentReminders: true },
        customerCommunication: { paymentReminders: true },
      },
    });

    await applyProviderPreferencesPatch(TENANT_ID, {
      capabilities: [{ id: "payment_reminders", enabled: false }],
    });

    const channelPolicy = writtenChannelPolicy();
    expect(channelPolicy.email).toMatchObject({ paymentReminders: false });
    expect(channelPolicy.customerCommunication).toMatchObject({
      paymentReminders: true,
    });
  });

  it("cascades customerCommunication follow-up toggles into email and sms without inventing extra keys", async () => {
    stored = makeRow({
      channelPolicy: {
        email: { outboundEnabled: true, quoteDelivery: true, quoteFollowUps: true },
        sms: { needsYouNudges: true },
      },
    });

    await applyProviderPreferencesPatch(TENANT_ID, {
      customerCommunication: {
        reviewRequests: true,
        quoteFollowUps: false,
        paymentReminders: true,
        receiptDelivery: false,
      },
    });

    const channelPolicy = writtenChannelPolicy();
    expect(channelPolicy.customerCommunication).toMatchObject({
      calendarInvites: true,
      appointmentConfirmations24h: true,
      appointmentReminders30m: true,
      statusUpdates: true,
      reviewRequests: true,
      receiptDelivery: false,
      quoteFollowUps: false,
      paymentReminders: true,
    });
    expect(channelPolicy.email).toEqual({
      outboundEnabled: true,
      quoteDelivery: true,
      quoteFollowUps: false,
      paymentReminders: true,
      receiptDelivery: false,
    });
    expect(channelPolicy.sms).toEqual({
      needsYouNudges: true,
      paymentReminders: true,
    });
    expect(channelPolicy.reviews).toEqual({ enabled: true });
  });
});

describe("applyProviderPreferencesPatch lead alerts", () => {
  it("writes lead alert prefs into channelPolicy and keeps sibling policies", async () => {
    stored = makeRow({
      channelPolicy: { sms: { needsYouNudges: true }, leadAlerts: { mapLink: false } },
    });

    const view = await applyProviderPreferencesPatch(TENANT_ID, {
      leadAlerts: { format: "one_line", source: false },
    });

    expect(writtenChannelPolicy()).toMatchObject({
      sms: { needsYouNudges: true },
      leadAlerts: {
        format: "one_line",
        source: false,
        contact: true,
        address: true,
        mapLink: false,
      },
    });
    expect(view.leadAlerts).toEqual({
      format: "one_line",
      source: false,
      contact: true,
      address: true,
      mapLink: false,
    });
  });
});
