// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  findProfile,
  findCustomers,
  createLead,
  reserveKey,
  completeKey,
  releaseKey,
  deliverStorefrontLead,
  createNotification,
  resolveOrCreateCustomer,
  captureLeadSafely,
  recordMetaLeadReceipt,
  findFormRouteForLead,
  recordMetaConnectionEvent,
  findServices,
  raiseBoxUnknownOnce,
} = vi.hoisted(() => ({
  findProfile: vi.fn(),
  findCustomers: vi.fn(),
  createLead: vi.fn(),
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
  findServices: vi.fn(),
  raiseBoxUnknownOnce: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: findProfile },
    customer: { findMany: findCustomers },
    lead: { create: createLead },
    providerService: { findMany: findServices },
  },
}));
vi.mock("@/records/lib/meta/connect/form-routes", () => ({ findFormRouteForLead }));
vi.mock("@/records/lib/meta/connect/events", () => ({ recordMetaConnectionEvent }));
vi.mock("@/records/lib/idempotency/reserve-key", () => ({ reserveKey, completeKey, releaseKey }));
vi.mock("@/records/lib/comms/deliver-storefront-lead", () => ({ deliverStorefrontLead }));
vi.mock("@/records/lib/notifications", () => ({ createNotification }));
vi.mock("@/records/lib/customers/resolve-or-create", () => ({ resolveOrCreateCustomer }));
vi.mock("@/records/lib/provider-leads/capture", () => ({ captureLeadSafely }));
vi.mock("@/records/lib/meta/lead-receipts", () => ({ recordMetaLeadReceipt }));
vi.mock("@/records/lib/meta/health/box-unknown", () => ({ raiseBoxUnknownOnce }));
vi.mock("@/records/lib/meta/results/queue", () => ({ queueMetaResults: vi.fn() }));

import {
  metaLeadConsentSms,
  metaLeadTextingHeld,
  processMetaLead,
  readMetaLeadAdsConfig,
  type MetaLeadAdsConfig,
} from "@/records/lib/meta/process-lead-ad";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
// A connected business's Page: the homeowner path these tests cover. Village's
// own Page (connectionId null) files an operator prospect instead; see
// village-prospect-lead.test.ts.
const config: MetaLeadAdsConfig = {
  pageAccessToken: "page-token",
  providerProfileId: PROFILE,
  connectionId: "conn_main",
  textingMode: "all",
};
const change = { leadgenId: "lg_1", pageId: "page_1", formId: "f_1", adId: "ad_1" };

type GraphOptions = {
  status?: number;
  adId?: string | null;
  formName?: string | null;
  testLeadIds?: string[];
  /** custom_disclaimer_responses on the lead, as Meta sends them. */
  disclaimer?: Array<{ checkbox_key: string; is_checked: string }>;
};

/** Answers the lead fetch, the form name, and the form's test_leads list by URL. */
function graph(
  fields: Array<{ name: string; values: string[] }>,
  opts: GraphOptions | number = {},
) {
  const o: GraphOptions = typeof opts === "number" ? { status: opts } : opts;
  const status = o.status ?? 200;
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (status !== 200) return new Response(JSON.stringify({ error: { code: 2 } }), { status });
    if (url.includes("/test_leads")) {
      return new Response(JSON.stringify({ data: (o.testLeadIds ?? []).map((id) => ({ id })) }));
    }
    if (url.includes("?fields=name&")) {
      return new Response(JSON.stringify({ id: "f_1", name: o.formName ?? null }));
    }
    return new Response(
      JSON.stringify({
        id: "lg_1",
        field_data: fields,
        ...(o.adId === null ? {} : { ad_id: o.adId ?? "ad_1" }),
        ad_name: "Hey Bill",
        campaign_name: "Signup Test",
        form_id: "f_1",
        platform: "ig",
        ...(o.disclaimer ? { custom_disclaimer_responses: o.disclaimer } : {}),
      }),
    );
  }) as unknown as typeof fetch & { mock: { calls: unknown[][] } };
}

const fullLead = [
  { name: "full_name", values: ["Jane Doe"] },
  { name: "phone_number", values: ["+14045550100"] },
  { name: "email", values: ["jane@example.com"] },
  { name: "what's_your_trade?", values: ["lawn_care"] },
];

describe("processMetaLead", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reserveKey.mockResolvedValue({ reserved: true });
    findProfile.mockResolvedValue({ id: PROFILE, userId: "user_1" });
    findCustomers.mockResolvedValue([]);
    captureLeadSafely.mockResolvedValue({ leadId: "plead_1", created: true });
    resolveOrCreateCustomer.mockResolvedValue("cust_1");
    createLead.mockResolvedValue({ id: "lead_1" });
    deliverStorefrontLead.mockResolvedValue({ status: "delivered", attempts: 1 });
    createNotification.mockResolvedValue({});
  });

  it("creates a Lead, texts the owner through comms, and notifies", async () => {
    const outcome = await processMetaLead(change, config, { fetch: graph(fullLead) });
    expect(outcome).toEqual({ status: "delivered", leadId: "lead_1" });

    expect(createLead.mock.calls[0]![0].data).toMatchObject({
      phone: "+14045550100",
      homeownerName: "Jane Doe",
      homeownerEmail: "jane@example.com",
      sourceChannel: "meta_lead_ad",
      sourceProviderId: PROFILE,
      utmSource: "instagram",
      utmMedium: "paid_social",
      utmCampaign: "Signup Test",
      utmContent: "Hey Bill",
    });

    const delivery = deliverStorefrontLead.mock.calls[0]![0];
    expect(delivery.providerProfileId).toBe(PROFILE);
    expect(delivery.leadId).toBe("lead_1");
    expect(delivery.payload).toMatchObject({
      customerName: "Jane Doe",
      customerPhone: "+14045550100",
      customerEmail: "jane@example.com",
      leadId: "lead_1",
    });
    expect(delivery.payload.leadDetails.answers).toEqual([
      { question: "What's your trade?", answer: "Lawn care" },
    ]);
    expect(delivery.payload.leadDetails.source.kind).toBe("ad");
    // Vinny's first reply: "we got your request", texted by default (mode "all").
    expect(delivery.payload.instantQuote).toBeUndefined();
    expect(delivery.payload.consentSms).toBe(true);
    expect(delivery.payload.requestReceived).toEqual({ services: [] });

    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user_1", dedupKey: "meta_lead:lg_1", pushOnCreate: true }),
    );
    expect(completeKey).toHaveBeenCalledWith(
      { providerProfileId: PROFILE, toolName: "meta_leadgen", key: "lg_1" },
      { leadId: "lead_1" },
    );
  });

  it("does nothing for a leadgen id it already handled", async () => {
    reserveKey.mockResolvedValue({ reserved: false, result: { leadId: "lead_1" } });
    const fetchImpl = graph(fullLead);
    expect(await processMetaLead(change, config, { fetch: fetchImpl })).toEqual({
      status: "duplicate",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(createLead).not.toHaveBeenCalled();
  });

  it("records a lead with no phone but skips the text", async () => {
    const outcome = await processMetaLead(change, config, {
      fetch: graph([{ name: "full_name", values: ["No Phone"] }]),
    });
    expect(outcome).toEqual({ status: "no_phone", leadId: "lead_1" });
    expect(deliverStorefrontLead).not.toHaveBeenCalled();
    expect(createNotification).toHaveBeenCalled();
  });

  it("creates no lead and sends no text for a Meta testing-tool lead", async () => {
    const outcome = await processMetaLead(change, config, {
      fetch: graph([
        { name: "full_name", values: ["<test lead: dummy data for full_name>"] },
        { name: "phone_number", values: ["<test lead: dummy data for phone_number>"] },
      ]),
    });
    expect(outcome).toEqual({ status: "test" });
    expect(createLead).not.toHaveBeenCalled();
    expect(resolveOrCreateCustomer).not.toHaveBeenCalled();
    expect(deliverStorefrontLead).not.toHaveBeenCalled();
    expect(createNotification).not.toHaveBeenCalled();
    expect(completeKey).toHaveBeenCalledWith(expect.anything(), { test: true });
    expect(recordMetaLeadReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "conn_main", isTest: true }),
    );
  });

  it("skips a testing-tool lead with dummy zip and phone before any write", async () => {
    const outcome = await processMetaLead(change, config, {
      fetch: graph([
        { name: "full_name", values: ["<test lead: dummy data for full_name>"] },
        { name: "phone_number", values: ["<test lead: dummy data for phone_number>"] },
        { name: "zip_code", values: ["<test lead: dummy data for zip_code>"] },
      ]),
    });
    expect(outcome).toEqual({ status: "test" });
    expect(resolveOrCreateCustomer).not.toHaveBeenCalled();
    expect(createLead).not.toHaveBeenCalled();
    expect(deliverStorefrontLead).not.toHaveBeenCalled();
  });

  it("keeps only the ZIP when a real lead types a city into the zip field", async () => {
    const outcome = await processMetaLead(change, config, {
      fetch: graph([
        ...fullLead.filter((f) => f.name !== "phone_number"),
        { name: "phone_number", values: ["(404) 555-0100"] },
        { name: "zip_code", values: ["30319, Atlanta GA"] },
      ]),
    });
    expect(outcome.status).toBe("delivered");
    expect(resolveOrCreateCustomer.mock.calls[0]![0]).toMatchObject({
      phone: "+14045550100",
      zip: "30319",
    });
    expect(createLead.mock.calls[0]![0].data).toMatchObject({
      phone: "+14045550100",
      classifiedZip: "30319",
    });
    const delivery = deliverStorefrontLead.mock.calls[0]![0];
    expect(delivery.payload.customerPhone).toBe("+14045550100");
    expect(delivery.payload.leadDetails.address).toMatchObject({ zip: "30319" });
  });

  it("drops a zip field with no ZIP in it and still delivers", async () => {
    await processMetaLead(change, config, {
      fetch: graph([...fullLead, { name: "zip_code", values: ["near the lake, Atlanta"] }]),
    });
    expect(resolveOrCreateCustomer.mock.calls[0]![0].zip).toBeNull();
    expect(createLead.mock.calls[0]![0].data).not.toHaveProperty("classifiedZip");
  });

  it("still delivers the lead and first reply when a customer field is too long", async () => {
    const tooLong = Object.assign(new Error("The provided value for the column is too long"), {
      code: "P2000",
    });
    resolveOrCreateCustomer.mockRejectedValueOnce(tooLong).mockResolvedValueOnce("cust_2");
    const outcome = await processMetaLead(change, config, {
      fetch: graph([...fullLead, { name: "street_address", values: ["742 Ponce de Leon Ave NE"] }]),
    });
    expect(outcome).toEqual({ status: "delivered", leadId: "lead_1" });
    expect(resolveOrCreateCustomer).toHaveBeenCalledTimes(2);
    expect(resolveOrCreateCustomer.mock.calls[1]![0]).toMatchObject({
      addressLine1: null,
      zip: null,
      phone: "+14045550100",
    });
    expect(captureLeadSafely).toHaveBeenCalledWith(
      expect.objectContaining({ customerId: "cust_2" }),
    );
    expect(deliverStorefrontLead).toHaveBeenCalledTimes(1);
  });

  it("delivers without a customer when even the bare customer write is too long", async () => {
    const tooLong = Object.assign(new Error("too long"), { code: "P2000" });
    resolveOrCreateCustomer.mockRejectedValue(tooLong);
    const outcome = await processMetaLead(change, config, { fetch: graph(fullLead) });
    expect(outcome).toEqual({ status: "delivered", leadId: "lead_1" });
    expect(captureLeadSafely).not.toHaveBeenCalled();
    expect(deliverStorefrontLead).toHaveBeenCalledTimes(1);
  });

  it("lets Meta retry when the customer write fails for another reason", async () => {
    resolveOrCreateCustomer.mockRejectedValue(new Error("connection refused"));
    const outcome = await processMetaLead(change, config, { fetch: graph(fullLead) });
    expect(outcome.status).toBe("retry_later");
    expect(releaseKey).toHaveBeenCalled();
    expect(deliverStorefrontLead).not.toHaveBeenCalled();
  });

  it("writes a receipt for a delivered lead, with the connection when there is one", async () => {
    const connected = { ...config, connectionId: "conn_1" };
    await processMetaLead(change, connected, { fetch: graph(fullLead) });
    const receipt = recordMetaLeadReceipt.mock.calls[0]![0];
    expect(receipt).toMatchObject({
      change,
      connectionId: "conn_1",
      isTest: false,
      providerLeadId: "plead_1",
      legacyLeadId: "lead_1",
    });
    expect(receipt.lead).toMatchObject({
      adId: "ad_1",
      campaignName: "Signup Test",
      platform: "ig",
    });
  });

  it("creates no lead for an API test lead with real-looking answers", async () => {
    const fetchImpl = graph(fullLead, { adId: null, testLeadIds: ["lg_1"] });
    const outcome = await processMetaLead(change, config, { fetch: fetchImpl });
    expect(outcome).toEqual({ status: "test" });
    expect(createLead).not.toHaveBeenCalled();
    expect(deliverStorefrontLead).not.toHaveBeenCalled();
  });

  it("delivers an organic lead that is not on the form's test list", async () => {
    const outcome = await processMetaLead(change, config, {
      fetch: graph(fullLead, { adId: null, testLeadIds: [] }),
    });
    expect(outcome.status).toBe("delivered");
  });

  it("passes services, address, timing, and note for Vinny's first reply", async () => {
    const outcome = await processMetaLead(change, config, {
      fetch: graph([
        ...fullLead,
        { name: "which_service_do_you_need?", values: ["house_wash"] },
        { name: "when_do_you_need_it?", values: ["this_week"] },
        { name: "message", values: ["Two story, vinyl siding"] },
        { name: "street_address", values: ["742 Ponce de Leon Ave NE"] },
        { name: "city", values: ["Atlanta"] },
        { name: "state", values: ["GA"] },
        { name: "zip_code", values: ["30306"] },
      ]),
    });
    expect(outcome.status).toBe("delivered");

    const delivery = deliverStorefrontLead.mock.calls[0]![0];
    expect(delivery.payload.requestReceived).toEqual({ services: ["house wash"] });
    expect(delivery.payload.consentSms).toBe(true);
    expect(delivery.payload.leadDetails).toMatchObject({
      service: "House wash",
      timing: "This week",
      message: "Two story, vinyl siding",
      address: { line1: "742 Ponce de Leon Ave NE", city: "Atlanta", state: "GA", zip: "30306" },
    });
    expect(createLead.mock.calls[0]![0].data).toMatchObject({
      homeownerAddress: "742 Ponce de Leon Ave NE, Atlanta, GA 30306",
      classifiedZip: "30306",
    });
    expect(resolveOrCreateCustomer.mock.calls[0]![0]).toMatchObject({
      addressLine1: "742 Ponce de Leon Ave NE",
      city: "Atlanta",
      state: "GA",
      zip: "30306",
    });
  });

  it("uses the form's name for the owner only when no question names a service", async () => {
    await processMetaLead(change, config, {
      fetch: graph(fullLead, { formName: "Spring cleanup" }),
    });
    const delivery = deliverStorefrontLead.mock.calls[0]![0];
    // The form name is the owner's; the customer's text uses the unknown-service line.
    expect(delivery.payload.requestReceived).toEqual({ services: [] });
    expect(delivery.payload.leadDetails.service).toBe("Spring cleanup");
    expect(captureLeadSafely.mock.calls[0]![0]).toMatchObject({
      source: "lead_ad",
      serviceSummary: "Spring cleanup",
    });
  });

  it("matches an existing customer by phone before email", async () => {
    findCustomers.mockResolvedValue([
      { id: "by_email", email: "jane@example.com", phone: "+14045559999" },
      { id: "by_phone", email: "other@example.com", phone: "(404) 555-0100" },
    ]);
    await processMetaLead(change, config, { fetch: graph(fullLead) });
    expect(findCustomers.mock.calls[0]![0].where.providerProfileId).toBe(PROFILE);
    expect(resolveOrCreateCustomer.mock.calls[0]![0].customerId).toBe("by_phone");
  });

  it("keeps a service answer that is not a service name out of the customer's text", async () => {
    await processMetaLead(change, config, {
      fetch: graph([
        ...fullLead,
        { name: "how_did_you_hear_about_our_services?", values: ["Saw your truck on Main St"] },
      ]),
    });
    const delivery = deliverStorefrontLead.mock.calls[0]![0];
    expect(delivery.payload.requestReceived).toEqual({ services: [] });
    expect(delivery.payload.leadDetails.service).toBe("Saw your truck on Main St");
  });

  it("does not give a phone match an email another customer uses", async () => {
    findCustomers.mockResolvedValue([
      { id: "by_phone", email: null, phone: "+14045550100" },
      { id: "by_email", email: "jane@example.com", phone: null },
    ]);
    await processMetaLead(change, config, { fetch: graph(fullLead) });
    expect(resolveOrCreateCustomer.mock.calls[0]![0]).toMatchObject({
      customerId: "by_phone",
      email: null,
    });
  });

  it("gives a phone match the lead's email when no one else uses it", async () => {
    findCustomers.mockResolvedValue([{ id: "by_phone", email: null, phone: "+14045550100" }]);
    await processMetaLead(change, config, { fetch: graph(fullLead) });
    expect(resolveOrCreateCustomer.mock.calls[0]![0]).toMatchObject({
      customerId: "by_phone",
      email: "jane@example.com",
    });
  });

  it("falls back to an email match when no phone matches", async () => {
    findCustomers.mockResolvedValue([
      { id: "by_email", email: "JANE@example.com", phone: "+14045559999" },
    ]);
    await processMetaLead(change, config, { fetch: graph(fullLead) });
    expect(resolveOrCreateCustomer.mock.calls[0]![0].customerId).toBe("by_email");
  });

  it("holds the first reply in checkbox mode until the box can be read", async () => {
    await processMetaLead(
      change,
      { ...config, textingMode: "checkbox" },
      {
        fetch: graph(fullLead),
      },
    );
    expect(deliverStorefrontLead.mock.calls[0]![0].payload.consentSms).toBe(false);
  });

  it("releases the key so Meta's retry can try again when Graph is down", async () => {
    const outcome = await processMetaLead(change, config, { fetch: graph([], 503) });
    expect(outcome.status).toBe("retry_later");
    expect(releaseKey).toHaveBeenCalled();
    expect(createLead).not.toHaveBeenCalled();
  });

  it("fails without retry on a bad token", async () => {
    const outcome = await processMetaLead(change, config, { fetch: graph([], 400) });
    expect(outcome.status).toBe("failed");
    expect(releaseKey).toHaveBeenCalled();
  });

  it("fails when the configured provider profile does not exist", async () => {
    findProfile.mockResolvedValue(null);
    const outcome = await processMetaLead(change, config, { fetch: graph(fullLead) });
    expect(outcome).toEqual({ status: "failed", reason: "provider_profile_not_found" });
    expect(releaseKey).toHaveBeenCalled();
  });

  it("still finishes when the in-app notification fails", async () => {
    createNotification.mockRejectedValue(new Error("db down"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const outcome = await processMetaLead(change, config, { fetch: graph(fullLead) });
    expect(outcome.status).toBe("delivered");
    expect(completeKey).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("processMetaLead on a connected Page", () => {
  const connected: MetaLeadAdsConfig = { ...config, connectionId: "conn1" };

  beforeEach(() => {
    vi.clearAllMocks();
    reserveKey.mockResolvedValue({ reserved: true });
    findProfile.mockResolvedValue({ id: PROFILE, userId: "user_1" });
    findCustomers.mockResolvedValue([]);
    captureLeadSafely.mockResolvedValue({ leadId: "plead_1", created: true });
    resolveOrCreateCustomer.mockResolvedValue("cust_1");
    createLead.mockResolvedValue({ id: "lead_1" });
    deliverStorefrontLead.mockResolvedValue({ status: "delivered", attempts: 1 });
    createNotification.mockResolvedValue({});
    findServices.mockResolvedValue([{ id: "svc_leaf", name: "Fall leaf cleanup" }]);
  });

  it("takes no lead and sends no text from a form the connector switched off", async () => {
    findFormRouteForLead.mockResolvedValue({
      formName: "Old form",
      enabled: false,
      questionMap: {},
      answerServiceMap: {},
    });
    const out = await processMetaLead(change, connected, { fetch: graph(fullLead) });
    expect(out).toEqual({ status: "form_off" });
    expect(createLead).not.toHaveBeenCalled();
    expect(deliverStorefrontLead).not.toHaveBeenCalled();
    expect(recordMetaLeadReceipt).toHaveBeenCalledWith(
      expect.objectContaining({ connectionId: "conn1", isTest: false }),
    );
    expect(completeKey).toHaveBeenCalled();
  });

  it("a test lead on a switched-off form is still a test (never counted)", async () => {
    findFormRouteForLead.mockResolvedValue({
      formName: "Old form",
      enabled: false,
      questionMap: {},
      answerServiceMap: {},
    });
    const testFields = [{ name: "full_name", values: ["<test lead: dummy data for full_name>"] }];
    const out = await processMetaLead(change, connected, { fetch: graph(testFields) });
    expect(out).toEqual({ status: "test" });
    expect(recordMetaLeadReceipt).toHaveBeenCalledWith(expect.objectContaining({ isTest: true }));
    expect(recordMetaLeadReceipt).not.toHaveBeenCalledWith(
      expect.objectContaining({ isTest: false }),
    );
  });

  it("reads answers through Vinny's match: the menu name, never the form name", async () => {
    findFormRouteForLead.mockResolvedValue({
      formName: "Untitled form 11/28/2026",
      enabled: true,
      questionMap: { "pick_one:": "service", "when?": "timing" },
      answerServiceMap: { "leaf cleanup": "svc_leaf" },
    });
    const fields = [
      { name: "full_name", values: ["Marcus Hill"] },
      { name: "phone_number", values: ["+14045550193"] },
      { name: "pick_one:", values: ["leaf_cleanup"] },
      { name: "when?", values: ["next_2_weeks"] },
    ];
    const out = await processMetaLead(change, connected, { fetch: graph(fields) });
    expect(out.status).toBe("delivered");
    const payload = deliverStorefrontLead.mock.calls[0]![0].payload;
    expect(payload.requestReceived).toEqual({ services: ["fall leaf cleanup"] });
    expect(JSON.stringify(payload.requestReceived)).not.toContain("Untitled");
    expect(payload.leadDetails.timing).toBe("Next 2 weeks");
  });

  describe("the texting-box rule (Only people who tick the texting box)", () => {
    const checkbox: MetaLeadAdsConfig = { ...connected, textingMode: "checkbox" };
    const route = {
      formName: "Fall cleanup form",
      enabled: true,
      questionMap: {},
      answerServiceMap: {},
      questions: [{ key: "zip_code", type: "ZIP", label: "Zip code", options: [] }],
      textingBoxKey: "optional_1",
      textingBoxReadAt: new Date("2026-11-29T12:00:00Z"),
    };
    const fields = [
      { name: "full_name", values: ["Owen Bell"] },
      { name: "phone_number", values: ["+14045550128"] },
      { name: "zip_code", values: ["30338"] },
    ];

    it("texts a person who ticked the box", async () => {
      findFormRouteForLead.mockResolvedValue(route);
      await processMetaLead(change, checkbox, {
        fetch: graph(fields, { disclaimer: [{ checkbox_key: "optional_1", is_checked: "1" }] }),
      });
      const payload = deliverStorefrontLead.mock.calls[0]![0].payload;
      expect(payload.consentSms).toBe(true);
      expect(payload).not.toHaveProperty("textingHeld");
      expect(recordMetaLeadReceipt).toHaveBeenCalledWith(
        expect.objectContaining({ textingBoxTicked: true, textingHeld: null }),
      );
    });

    it("holds back for a person who left it empty: the owner's text says to call", async () => {
      findFormRouteForLead.mockResolvedValue(route);
      const out = await processMetaLead(change, checkbox, {
        fetch: graph(fields, { disclaimer: [{ checkbox_key: "optional_1", is_checked: "" }] }),
      });
      expect(out.status).toBe("delivered");
      const payload = deliverStorefrontLead.mock.calls[0]![0].payload;
      expect(payload.consentSms).toBe(false);
      expect(payload.textingHeld).toBe("not_ticked");
      expect(recordMetaLeadReceipt).toHaveBeenCalledWith(
        expect.objectContaining({
          textingBoxTicked: false,
          textingHeld: "not_ticked",
          formName: "Fall cleanup form",
          answers: [{ question: "Zip code", answer: "30338" }],
        }),
      );
    });

    it("counts a box Meta left out of the responses as not ticked", async () => {
      findFormRouteForLead.mockResolvedValue(route);
      await processMetaLead(change, checkbox, { fetch: graph(fields) });
      expect(deliverStorefrontLead.mock.calls[0]![0].payload.textingHeld).toBe("not_ticked");
    });

    it("sends every lead from a form with no texting box to the owner", async () => {
      findFormRouteForLead.mockResolvedValue({ ...route, textingBoxKey: null });
      await processMetaLead(change, checkbox, {
        fetch: graph(fields, { disclaimer: [{ checkbox_key: "terms", is_checked: "1" }] }),
      });
      const payload = deliverStorefrontLead.mock.calls[0]![0].payload;
      expect(payload.consentSms).toBe(false);
      expect(payload.textingHeld).toBe("no_box");
    });

    it("never reads a box it couldn't check as no box: box_unknown, still the owner calls", async () => {
      findFormRouteForLead.mockResolvedValue({
        ...route,
        textingBoxKey: null,
        textingBoxReadAt: null,
      });
      await processMetaLead(change, checkbox, {
        fetch: graph(fields, { disclaimer: [{ checkbox_key: "optional_1", is_checked: "1" }] }),
      });
      const payload = deliverStorefrontLead.mock.calls[0]![0].payload;
      expect(payload.consentSms).toBe(false);
      expect(payload.textingHeld).toBe("box_unknown");
      expect(recordMetaLeadReceipt).toHaveBeenCalledWith(
        expect.objectContaining({ textingBoxTicked: null, textingHeld: "box_unknown" }),
      );
    });

    it("raises the owner's one Needs You item for the form, not per lead", async () => {
      findFormRouteForLead.mockResolvedValue({
        ...route,
        textingBoxKey: null,
        textingBoxReadAt: null,
      });
      await processMetaLead(change, checkbox, { fetch: graph(fields) });
      expect(raiseBoxUnknownOnce).toHaveBeenCalledWith({
        providerProfileId: PROFILE,
        connectionId: "conn1",
        formId: "f_1",
        formName: "Fall cleanup form",
      });
    });

    it("raises nothing when the box was read", async () => {
      findFormRouteForLead.mockResolvedValue(route);
      await processMetaLead(change, checkbox, { fetch: graph(fields) });
      expect(raiseBoxUnknownOnce).not.toHaveBeenCalled();
    });

    it("gives a held lead's text the lead id, captured before the owner is texted", async () => {
      findFormRouteForLead.mockResolvedValue(route);
      await processMetaLead(change, checkbox, { fetch: graph(fields) });
      const payload = deliverStorefrontLead.mock.calls[0]![0].payload;
      expect(payload.providerLeadId).toBe("plead_1");
      expect(captureLeadSafely.mock.invocationCallOrder[0]!).toBeLessThan(
        deliverStorefrontLead.mock.invocationCallOrder[0]!,
      );
    });

    it("marks a lead the daily check pulled in as received by sweep", async () => {
      findFormRouteForLead.mockResolvedValue(route);
      await processMetaLead(change, checkbox, { fetch: graph(fields), receivedVia: "sweep" });
      expect(recordMetaLeadReceipt).toHaveBeenCalledWith(
        expect.objectContaining({ receivedVia: "sweep" }),
      );
    });

    it("treats a form Village hasn't synced as box_unknown", async () => {
      findFormRouteForLead.mockResolvedValue(null);
      await processMetaLead(change, checkbox, { fetch: graph(fields) });
      expect(deliverStorefrontLead.mock.calls[0]![0].payload.textingHeld).toBe("box_unknown");
    });

    it("texts everyone under the default, ticked or not", async () => {
      findFormRouteForLead.mockResolvedValue(route);
      await processMetaLead(change, connected, {
        fetch: graph(fields, { disclaimer: [{ checkbox_key: "optional_1", is_checked: "" }] }),
      });
      const payload = deliverStorefrontLead.mock.calls[0]![0].payload;
      expect(payload.consentSms).toBe(true);
      expect(payload).not.toHaveProperty("textingHeld");
    });
  });

  it("a form Village hasn't seen yet still comes in (new forms join on)", async () => {
    findFormRouteForLead.mockResolvedValue(null);
    const out = await processMetaLead(change, connected, { fetch: graph(fullLead) });
    expect(out.status).toBe("delivered");
  });

  it("records where a connected Page's test lead landed, for the connect page", async () => {
    findFormRouteForLead.mockResolvedValue(null);
    const testFields = [
      { name: "full_name", values: ["<test lead: dummy data for full_name>"] },
      { name: "what_service?", values: ["<test lead: dummy data for what_service?>"] },
    ];
    const out = await processMetaLead(change, connected, { fetch: graph(testFields) });
    expect(out).toEqual({ status: "test" });
    expect(recordMetaConnectionEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "test_lead",
        connectionId: "conn1",
        detail: expect.objectContaining({ phase: "received", leadgenId: "lg_1", service: null }),
      }),
    );
    expect(deliverStorefrontLead).not.toHaveBeenCalled();
  });
});

describe("readMetaLeadAdsConfig", () => {
  it("needs a token and a uuid provider profile id", () => {
    process.env.META_PAGE_ACCESS_TOKEN = "tok";
    process.env.META_LEADS_PROVIDER_PROFILE_ID = PROFILE;
    expect(readMetaLeadAdsConfig()).toEqual({
      pageAccessToken: "tok",
      providerProfileId: PROFILE,
      connectionId: null,
      textingMode: "all",
    });
    process.env.META_LEADS_PROVIDER_PROFILE_ID = "not-a-uuid";
    expect(readMetaLeadAdsConfig()).toBeNull();
    delete process.env.META_PAGE_ACCESS_TOKEN;
    delete process.env.META_LEADS_PROVIDER_PROFILE_ID;
    expect(readMetaLeadAdsConfig()).toBeNull();
  });
});

describe("metaLeadConsentSms", () => {
  it("says why Vinny holds back: the box left empty, or a form with no texting box", () => {
    expect(metaLeadTextingHeld("all", false)).toBeNull();
    expect(metaLeadTextingHeld("checkbox", true)).toBeNull();
    expect(metaLeadTextingHeld("checkbox", false)).toBe("not_ticked");
    expect(metaLeadTextingHeld("checkbox", null)).toBe("no_box");
    expect(metaLeadTextingHeld("checkbox", null, false)).toBe("box_unknown");
    expect(metaLeadTextingHeld("all", null, false)).toBeNull();
  });

  it("texts everyone in mode all, and only a ticked box in checkbox mode", () => {
    expect(metaLeadConsentSms("all", null)).toBe(true);
    expect(metaLeadConsentSms("all", false)).toBe(true);
    expect(metaLeadConsentSms("checkbox", true)).toBe(true);
    expect(metaLeadConsentSms("checkbox", false)).toBe(false);
    expect(metaLeadConsentSms("checkbox", null)).toBe(false);
  });
});
