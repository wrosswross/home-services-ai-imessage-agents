// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const m = vi.hoisted(() => ({
  findProfile: vi.fn(),
  findCustomers: vi.fn(),
  createLead: vi.fn(),
  findServices: vi.fn(),
  accountFind: vi.fn(),
  accountCreate: vi.fn(),
  accountUpdate: vi.fn(),
  reserveKey: vi.fn(),
  completeKey: vi.fn(),
  releaseKey: vi.fn(),
  deliverStorefrontLead: vi.fn(),
  createNotification: vi.fn(),
  resolveOrCreateCustomer: vi.fn(),
  captureLeadSafely: vi.fn(),
  recordMetaLeadReceipt: vi.fn(),
  findFormRouteForLead: vi.fn(),
  recordMetaConnectionEvent: vi.fn(),
  raiseBoxUnknownOnce: vi.fn(),
  queueMetaResults: vi.fn(),
  comms: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: m.findProfile },
    customer: { findMany: m.findCustomers },
    lead: { create: m.createLead },
    providerService: { findMany: m.findServices },
    adminAccount: { findFirst: m.accountFind, create: m.accountCreate, update: m.accountUpdate },
  },
}));
vi.mock("@/records/lib/meta/connect/form-routes", () => ({ findFormRouteForLead: m.findFormRouteForLead }));
vi.mock("@/records/lib/meta/connect/events", () => ({ recordMetaConnectionEvent: m.recordMetaConnectionEvent }));
vi.mock("@/records/lib/idempotency/reserve-key", () => ({
  reserveKey: m.reserveKey,
  completeKey: m.completeKey,
  releaseKey: m.releaseKey,
}));
vi.mock("@/records/lib/comms/deliver-storefront-lead", () => ({ deliverStorefrontLead: m.deliverStorefrontLead }));
vi.mock("@/records/lib/notifications", () => ({ createNotification: m.createNotification }));
vi.mock("@/records/lib/customers/resolve-or-create", () => ({ resolveOrCreateCustomer: m.resolveOrCreateCustomer }));
vi.mock("@/records/lib/provider-leads/capture", () => ({ captureLeadSafely: m.captureLeadSafely }));
vi.mock("@/records/lib/meta/lead-receipts", () => ({ recordMetaLeadReceipt: m.recordMetaLeadReceipt }));
vi.mock("@/records/lib/meta/health/box-unknown", () => ({ raiseBoxUnknownOnce: m.raiseBoxUnknownOnce }));
vi.mock("@/records/lib/meta/results/queue", () => ({ queueMetaResults: m.queueMetaResults }));
vi.mock("@/records/lib/comms/server", () => ({
  CommsNotConfiguredError: class extends Error {},
  signedCommsFetchWithRetry: m.comms,
}));

import { processMetaLead, type MetaLeadAdsConfig } from "@/records/lib/meta/process-lead-ad";
import {
  formNoteBody,
  leadCreatedAtIso,
  prospectFieldsFromForm,
  prospectFirstName,
} from "@/records/lib/meta/village-prospect-lead";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
const ACCOUNT = "8b1c2d3e-4f50-4a6b-9c7d-0e1f2a3b4c5d";
const HOUSE = "00000000-0000-0000-0000-000000000000";
const NOW = new Date("2026-12-03T15:05:00Z");
const envConfig: MetaLeadAdsConfig = {
  pageAccessToken: "page-token",
  providerProfileId: PROFILE,
  connectionId: null,
  textingMode: "all",
};
const change = { leadgenId: "lg_1", pageId: "village_page", formId: "f_1", adId: "ad_1" };

const ownerLead = [
  { name: "full_name", values: ["Jane Doe"] },
  { name: "phone_number", values: ["+14045550100"] },
  { name: "email", values: ["jane@example.com"] },
  { name: "what_service_does_your_business_offer?", values: ["pressure_washing"] },
  { name: "business_name", values: ["Shine Up Wash"] },
  { name: "what_area_do_you_serve?", values: ["Marietta and Smyrna"] },
];

/** The lead, its form name and the form's test_leads list, by URL. */
function graph(
  fields: Array<{ name: string; values: string[] }>,
  opts: { createdTime?: string; platform?: string; testLeadIds?: string[] } = {},
) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/test_leads")) {
      return new Response(JSON.stringify({ data: (opts.testLeadIds ?? []).map((id) => ({ id })) }));
    }
    if (url.includes("?fields=name&")) return new Response(JSON.stringify({ id: "f_1", name: "Village owners" }));
    return new Response(
      JSON.stringify({
        id: "lg_1",
        created_time: opts.createdTime ?? "2026-12-03T15:00:00+0000",
        field_data: fields,
        ad_id: "ad_1",
        ad_name: "Owners",
        campaign_name: "Village signups",
        form_id: "f_1",
        platform: opts.platform ?? "fb",
      }),
    );
  }) as unknown as typeof fetch;
}

const commsSaid = (body: Record<string, unknown>, status = 202) =>
  m.comms.mockResolvedValue(new Response(JSON.stringify(body), { status }));
const commsPayload = () => JSON.parse(m.comms.mock.calls[0]![2].body as string);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  m.reserveKey.mockResolvedValue({ reserved: true });
  m.findProfile.mockResolvedValue({ id: PROFILE, userId: "founder_user" });
  m.findCustomers.mockResolvedValue([]);
  m.resolveOrCreateCustomer.mockResolvedValue("cust_1");
  m.createLead.mockResolvedValue({ id: "lead_1" });
  m.captureLeadSafely.mockResolvedValue({ leadId: "plead_1", created: true });
  m.deliverStorefrontLead.mockResolvedValue({ status: "delivered", attempts: 1 });
  m.createNotification.mockResolvedValue({});
  m.findFormRouteForLead.mockResolvedValue(null);
  m.accountFind.mockResolvedValue(null);
  m.accountCreate.mockResolvedValue({ id: ACCOUNT });
  m.accountUpdate.mockResolvedValue({ id: ACCOUNT });
  commsSaid({ willText: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Village's own Page", () => {
  it("files an operator prospect, puts a card on Avery's Leads board, and calls comms", async () => {
    const outcome = await processMetaLead(change, envConfig, { fetch: graph(ownerLead) });
    expect(outcome).toEqual({ status: "prospect", adminAccountId: ACCOUNT, willText: true });

    // The card on Avery's board: a lead-only customer and a Facebook ad lead.
    expect(m.resolveOrCreateCustomer).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: PROFILE,
        name: "Jane Doe",
        phone: "+14045550100",
        email: "jane@example.com",
        leadOnly: true,
      }),
    );
    expect(m.captureLeadSafely).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: PROFILE,
        customerId: "cust_1",
        source: "lead_ad",
        serviceSummary: "Pressure washing",
        utm: expect.objectContaining({ utmSource: "facebook", utmCampaign: "Village signups" }),
      }),
    );
    // Nothing else in his account: no Lead row, no Vinny text, no owner text.
    expect(m.createLead).not.toHaveBeenCalled();
    expect(m.deliverStorefrontLead).not.toHaveBeenCalled();
    expect(m.createNotification).not.toHaveBeenCalled();

    expect(m.accountCreate).toHaveBeenCalledWith({
      data: {
        businessName: "Shine Up Wash",
        contactName: "Jane Doe",
        phone: "+14045550100",
        trade: "Pressure washing",
        area: "Marietta and Smyrna",
        source: "Facebook ad",
        notes: {
          create: {
            authorUserId: "founder_user",
            body: [
              "From the Facebook form",
              "What service does your business offer?: Pressure washing",
              "Business name: Shine Up Wash",
              "What area do you serve?: Marietta and Smyrna",
            ].join("\n"),
          },
        },
      },
      select: { id: true },
    });

    expect(m.comms).toHaveBeenCalledTimes(1);
    expect(m.comms.mock.calls[0]![0]).toBe(HOUSE);
    expect(m.comms.mock.calls[0]![1]).toBe("/api/prospect/meta-lead-start");
    expect(commsPayload()).toMatchObject({
      firstName: "Jane",
      contactName: "Jane Doe",
      phoneE164: "+14045550100",
      platform: "fb",
      leadCreatedAt: "2026-12-03T15:00:00.000Z",
      receivedVia: "webhook",
      adminAccountId: ACCOUNT,
      tooOld: false,
      trade: "Pressure washing",
      businessName: "Shine Up Wash",
      area: "Marietta and Smyrna",
      mirrorProviderProfileId: PROFILE,
    });
    expect(commsPayload().answers).toHaveLength(3);

    expect(m.accountUpdate).toHaveBeenCalledWith({
      where: { id: ACCOUNT },
      data: { welcomeTextSentAt: NOW },
      select: { id: true },
    });
    expect(m.recordMetaLeadReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: null, isTest: false, providerLeadId: "plead_1", receivedVia: "webhook" }),
    );
    expect(m.completeKey).toHaveBeenCalledWith(
      { providerProfileId: PROFILE, toolName: "meta_leadgen", key: "lg_1" },
      { adminAccountId: ACCOUNT },
    );
  });

  it("still hands them to comms when the board card can't be made, with his account as the copy", async () => {
    m.resolveOrCreateCustomer.mockRejectedValue(new Error("db down"));
    const outcome = await processMetaLead(change, envConfig, { fetch: graph(ownerLead) });
    expect(outcome).toMatchObject({ status: "prospect", willText: true });
    expect(m.captureLeadSafely).not.toHaveBeenCalled();
    // A customer row may exist without the card; comms must not skip them for it.
    expect(commsPayload().mirrorProviderProfileId).toBe(PROFILE);
    expect(m.recordMetaLeadReceipt).toHaveBeenCalledWith(expect.objectContaining({ providerLeadId: null }));

    vi.clearAllMocks();
    m.reserveKey.mockResolvedValue({ reserved: true });
    m.findProfile.mockResolvedValue({ id: PROFILE, userId: "founder_user" });
    m.findCustomers.mockResolvedValue([]);
    m.findFormRouteForLead.mockResolvedValue(null);
    m.accountFind.mockResolvedValue(null);
    m.accountCreate.mockResolvedValue({ id: ACCOUNT });
    m.resolveOrCreateCustomer.mockResolvedValue("cust_1");
    m.captureLeadSafely.mockResolvedValue(null);
    commsSaid({ willText: true });
    await processMetaLead(change, envConfig, { fetch: graph(ownerLead) });
    expect(commsPayload().mirrorProviderProfileId).toBe(PROFILE);
  });

  it("marks an Instagram lead as an Instagram ad, on the card too", async () => {
    await processMetaLead(change, envConfig, { fetch: graph(ownerLead, { platform: "ig" }) });
    expect(m.captureLeadSafely.mock.calls[0]![0].utm.utmSource).toBe("instagram");
    expect(m.accountCreate.mock.calls[0]![0].data.source).toBe("Instagram ad");
    expect(m.accountCreate.mock.calls[0]![0].data.notes.create.body).toMatch(/^From the Instagram form/);
    expect(commsPayload().platform).toBe("ig");
  });

  it("records no welcome text when comms won't text them", async () => {
    commsSaid({ willText: false, reason: "not_a_prospect" });
    const outcome = await processMetaLead(change, envConfig, { fetch: graph(ownerLead) });
    expect(outcome).toMatchObject({ status: "prospect", willText: false });
    expect(m.accountUpdate).not.toHaveBeenCalled();
  });

  it("updates an open account with the same phone instead of adding a second", async () => {
    m.accountFind.mockResolvedValue({
      id: "acc_old",
      contactName: "Jane D",
      trade: null,
      area: "Atlanta",
      source: "Referral",
      welcomeTextSentAt: null,
    });
    const outcome = await processMetaLead(change, envConfig, { fetch: graph(ownerLead) });
    expect(outcome).toMatchObject({ adminAccountId: "acc_old" });
    expect(m.accountCreate).not.toHaveBeenCalled();
    expect(m.accountFind.mock.calls[0]![0].where).toEqual({
      outcome: null,
      OR: [{ phone: "+14045550100" }, { phone: { endsWith: "4045550100" } }],
    });
    // Only blanks are filled; the note is added.
    expect(m.accountUpdate.mock.calls[0]![0]).toMatchObject({
      where: { id: "acc_old" },
      data: {
        trade: "Pressure washing",
        notes: { create: { authorUserId: "founder_user", body: expect.stringMatching(/^From the Facebook form/) } },
      },
    });
    expect(m.accountUpdate.mock.calls[0]![0].data).not.toHaveProperty("contactName");
    expect(m.accountUpdate.mock.calls[0]![0].data).not.toHaveProperty("area");
    expect(m.accountUpdate.mock.calls[0]![0].data).not.toHaveProperty("source");
    expect(commsPayload().adminAccountId).toBe("acc_old");
  });

  it("creates nothing and calls nothing for a test lead", async () => {
    const outcome = await processMetaLead(change, envConfig, {
      fetch: graph([
        { name: "full_name", values: ["<test lead: dummy data for full_name>"] },
        { name: "phone_number", values: ["<test lead: dummy data for phone_number>"] },
      ]),
    });
    expect(outcome).toEqual({ status: "test" });
    expect(m.accountFind).not.toHaveBeenCalled();
    expect(m.accountCreate).not.toHaveBeenCalled();
    expect(m.comms).not.toHaveBeenCalled();
    expect(m.createLead).not.toHaveBeenCalled();
    expect(m.captureLeadSafely).not.toHaveBeenCalled();
  });

  it("past 24 hours: pipeline row and note, and comms only texts Avery (too old)", async () => {
    commsSaid({ willText: false, reason: "too_old" });
    const outcome = await processMetaLead(change, envConfig, {
      fetch: graph(ownerLead, { createdTime: "2026-12-02T15:00:00+0000" }),
      receivedVia: "sweep",
    });
    expect(outcome).toMatchObject({ status: "prospect", willText: false });
    expect(m.accountCreate).toHaveBeenCalledTimes(1);
    expect(commsPayload()).toMatchObject({ tooOld: true, receivedVia: "sweep" });
    expect(m.accountUpdate).not.toHaveBeenCalled();
  });

  it("passes how and when the lead came, so comms picks the late copy", async () => {
    await processMetaLead(change, envConfig, { fetch: graph(ownerLead), receivedVia: "sweep" });
    expect(commsPayload()).toMatchObject({ receivedVia: "sweep", leadCreatedAt: "2026-12-03T15:00:00.000Z" });

    m.comms.mockClear();
    commsSaid({ willText: true });
    await processMetaLead(change, envConfig, {
      fetch: graph(ownerLead, { createdTime: "2026-12-03T14:30:00+0000" }),
    });
    expect(commsPayload()).toMatchObject({
      receivedVia: "webhook",
      leadCreatedAt: "2026-12-03T14:30:00.000Z",
      tooOld: false,
    });
  });

  it("keeps the pipeline row when comms is down", async () => {
    m.comms.mockRejectedValue(new Error("comms 503"));
    const outcome = await processMetaLead(change, envConfig, { fetch: graph(ownerLead) });
    expect(outcome).toMatchObject({ status: "prospect", willText: false });
    expect(m.accountCreate).toHaveBeenCalledTimes(1);
    expect(m.completeKey).toHaveBeenCalled();
  });
});

describe("unchanged paths", () => {
  it("a connected business's lead still goes through the homeowner path", async () => {
    const outcome = await processMetaLead(
      change,
      { ...envConfig, connectionId: "conn_1" },
      { fetch: graph(ownerLead) },
    );
    expect(outcome).toEqual({ status: "delivered", leadId: "lead_1" });
    expect(m.createLead).toHaveBeenCalled();
    expect(m.deliverStorefrontLead).toHaveBeenCalled();
    expect(m.accountCreate).not.toHaveBeenCalled();
    expect(m.comms).not.toHaveBeenCalled();
  });
});

describe("helpers", () => {
  it("takes the first word of the name through the lead form's check", () => {
    expect(prospectFirstName("Jane Doe")).toBe("Jane");
    expect(prospectFirstName("www.example.com Doe")).toBe("");
    expect(prospectFirstName("J4ne")).toBe("");
    expect(prospectFirstName(null)).toBe("");
  });

  it("reads trade, area and business name only from questions that ask for them", () => {
    expect(
      prospectFieldsFromForm(
        [
          { name: "how_did_you_hear_about_us?", values: ["facebook"] },
          { name: "where_did_you_find_us?", values: ["Instagram ad"] },
          { name: "what's_your_trade?", values: ["lawn_care"] },
          { name: "company_name", values: ["Green Acres"] },
        ],
        { address: { city: "Decatur", state: "GA" } },
      ),
    ).toEqual({ businessName: "Green Acres", trade: "Lawn care", area: "Decatur, GA" });
    // A question that only mentions the company, or asks what they need, fills nothing.
    expect(
      prospectFieldsFromForm(
        [
          { name: "how_did_you_hear_about_our_company?", values: ["Instagram"] },
          { name: "which_services_are_you_interested_in?", values: ["Lead form"] },
        ],
        { address: null },
      ),
    ).toEqual({ businessName: null, trade: null, area: null });
    expect(prospectFieldsFromForm([], { address: null })).toEqual({
      businessName: null,
      trade: null,
      area: null,
    });
  });

  it("writes the note within the column", () => {
    const long = Array.from({ length: 30 }, (_, i) => ({ question: `Q${i}`, answer: "x".repeat(200) }));
    expect(formNoteBody("fb", long).length).toBeLessThanOrEqual(2000);
    expect(formNoteBody("fb", [])).toBe("From the Facebook form\nNo answers besides name and contact.");
  });

  it("reads Meta's created_time", () => {
    expect(leadCreatedAtIso("2026-12-03T15:00:00+0000")).toBe("2026-12-03T15:00:00.000Z");
    expect(leadCreatedAtIso(null)).toBeNull();
    expect(leadCreatedAtIso("nonsense")).toBeNull();
  });
});
