// @vitest-environment node

import { createHmac } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  fetchMetaFormName,
  fetchMetaLead,
  formAnswersFromFields,
  readDisclaimerResponses,
  textingBoxKeyFrom,
  textingBoxTicked,
  humanizeMetaKey,
  isCustomerSafeService,
  isMetaTestLead,
  leadContactFromFields,
  metaLeadAttribution,
  metaLeadBody,
  MetaLeadFetchError,
  parseLeadgenWebhook,
  servicesForText,
  verifyMetaSignature,
  verifySubscription,
  type MetaLead,
} from "@/records/lib/meta/lead-ads";

const SECRET = "app-secret-123";
const sign = (body: string, secret = SECRET) =>
  `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

const lead = (overrides: Partial<MetaLead> = {}): MetaLead => ({
  id: "lg_1",
  createdTime: "2026-11-16T02:00:00+0000",
  fieldData: [
    { name: "full_name", values: ["Jane Doe"] },
    { name: "phone_number", values: ["+14045550100"] },
    { name: "email", values: ["Jane@Example.com"] },
    { name: "what's_your_trade?", values: ["pressure_washing"] },
    { name: "do_you_have_a_website?", values: ["yes"] },
  ],
  adId: "ad_1",
  adName: "Hey Bill",
  adsetId: "adset_1",
  adsetName: "US - Broad",
  campaignId: "camp_1",
  campaignName: "Signup Test - Nov",
  formId: "form_1",
  platform: "ig",
  isOrganic: false,
  disclaimerResponses: [],
  ...overrides,
});

describe("verifyMetaSignature", () => {
  const body = JSON.stringify({ object: "page", entry: [] });

  it("accepts Meta's sha256 HMAC of the raw body", () => {
    expect(verifyMetaSignature(body, sign(body), SECRET)).toBe(true);
  });

  it("rejects a wrong secret, a tampered body, and malformed headers", () => {
    expect(verifyMetaSignature(body, sign(body, "other"), SECRET)).toBe(false);
    expect(verifyMetaSignature(`${body} `, sign(body), SECRET)).toBe(false);
    expect(verifyMetaSignature(body, null, SECRET)).toBe(false);
    expect(verifyMetaSignature(body, "sha1=abc", SECRET)).toBe(false);
    expect(verifyMetaSignature(body, "sha256=zz", SECRET)).toBe(false);
    expect(verifyMetaSignature(body, sign(body), "")).toBe(false);
  });
});

describe("verifySubscription", () => {
  const params = (token: string, mode = "subscribe") =>
    new URLSearchParams({ "hub.mode": mode, "hub.verify_token": token, "hub.challenge": "1234" });

  it("echoes the challenge when the token matches", () => {
    expect(verifySubscription(params("tok"), "tok")).toBe("1234");
  });

  it("refuses a wrong token, wrong mode, or an unset token", () => {
    expect(verifySubscription(params("nope"), "tok")).toBeNull();
    expect(verifySubscription(params("tok", "unsubscribe"), "tok")).toBeNull();
    expect(verifySubscription(params("tok"), undefined)).toBeNull();
  });
});

describe("parseLeadgenWebhook", () => {
  it("returns each leadgen change once and skips other fields", () => {
    const changes = parseLeadgenWebhook({
      object: "page",
      entry: [
        {
          id: "page_1",
          changes: [
            {
              field: "leadgen",
              value: { leadgen_id: "lg_1", page_id: "page_1", form_id: 99, ad_id: "ad_1" },
            },
            { field: "feed", value: { post_id: "p" } },
            { field: "leadgen", value: { leadgen_id: "lg_1" } },
          ],
        },
        { id: "page_1", changes: [{ field: "leadgen", value: { leadgen_id: "lg_2" } }] },
      ],
    });
    expect(changes).toEqual([
      { leadgenId: "lg_1", pageId: "page_1", formId: "99", adId: "ad_1" },
      { leadgenId: "lg_2", pageId: "page_1", formId: null, adId: null },
    ]);
  });

  it("leaves the Page id null when neither the change nor the entry names it", () => {
    expect(
      parseLeadgenWebhook({
        object: "page",
        entry: [{ changes: [{ field: "leadgen", value: { leadgen_id: "lg_3" } }] }],
      }),
    ).toEqual([{ leadgenId: "lg_3", pageId: null, formId: null, adId: null }]);
  });

  it("ignores non-page objects and junk", () => {
    expect(parseLeadgenWebhook({ object: "instagram", entry: [] })).toEqual([]);
    expect(parseLeadgenWebhook(null)).toEqual([]);
    expect(
      parseLeadgenWebhook({
        object: "page",
        entry: [{ changes: [{ field: "leadgen", value: {} }] }],
      }),
    ).toEqual([]);
  });
});

describe("leadContactFromFields", () => {
  it("splits contact fields from readable question rows", () => {
    expect(leadContactFromFields(lead().fieldData)).toEqual({
      name: "Jane Doe",
      phone: "+14045550100",
      email: "jane@example.com",
      answers: [
        { question: "What's your trade?", answer: "Pressure washing" },
        { question: "Do you have a website?", answer: "Yes" },
      ],
      address: null,
      services: [],
      customerServices: [],
      timing: null,
      note: null,
      isTest: false,
    });
  });

  it("maps Meta's standard address fields by key and keeps them out of the answers", () => {
    const contact = leadContactFromFields([
      { name: "street_address", values: ["742 Ponce de Leon Ave NE"] },
      { name: "city", values: ["Atlanta"] },
      { name: "state", values: ["GA"] },
      { name: "zip_code", values: ["30306"] },
    ]);
    expect(contact.address).toEqual({
      line1: "742 Ponce de Leon Ave NE",
      city: "Atlanta",
      state: "GA",
      zip: "30306",
    });
    expect(contact.answers).toEqual([]);
    expect(leadContactFromFields([{ name: "post_code", values: ["30306"] }]).address).toEqual({
      zip: "30306",
    });
  });

  it("does not guess an address from a custom question", () => {
    const contact = leadContactFromFields([{ name: "where_is_the_job?", values: ["Decatur"] }]);
    expect(contact.address).toBeNull();
    expect(contact.answers).toEqual([{ question: "Where is the job?", answer: "Decatur" }]);
  });

  it("reads services, timing, and a note from questions that plainly ask for them", () => {
    const contact = leadContactFromFields([
      { name: "what_services_do_you_need?", values: ["house_wash", "driveway_cleaning"] },
      { name: "when_do_you_need_the_service?", values: ["this_week"] },
      { name: "anything_else_we_should_know?", values: ["Gate code 1234, dog in yard"] },
      { name: "what's_your_service_address?", values: ["12 Oak St"] },
    ]);
    expect(contact.services).toEqual(["House wash", "Driveway cleaning"]);
    expect(contact.customerServices).toEqual(["House wash", "Driveway cleaning"]);
    expect(contact.timing).toBe("This week");
    expect(contact.note).toBe("Gate code 1234, dog in yard");
    // Every answer still shows as an answer.
    expect(contact.answers).toHaveLength(4);
  });

  it("normalizes the phone to E.164 and drops ones that are not dialable", () => {
    expect(
      leadContactFromFields([{ name: "phone_number", values: ["(404) 555-0100"] }]).phone,
    ).toBe("+14045550100");
    expect(leadContactFromFields([{ name: "phone_number", values: ["call me"] }]).phone).toBeNull();
  });

  it("drops a malformed email", () => {
    expect(leadContactFromFields([{ name: "email", values: ["not an email"] }]).email).toBeNull();
  });

  it("flags Meta testing-tool leads and keeps their dummy values out of contact columns", () => {
    const contact = leadContactFromFields([
      { name: "full_name", values: ["<test lead: dummy data for full_name>"] },
      { name: "phone_number", values: ["<test lead: dummy data for phone_number>"] },
      { name: "email", values: ["<test lead: dummy data for email>"] },
    ]);
    expect(contact).toMatchObject({
      name: "Meta test lead",
      phone: null,
      email: null,
      isTest: true,
    });
    expect(metaLeadBody(lead(), contact)).toMatch(/^Test lead from Meta lead ad "Hey Bill"\./);
  });

  it("builds a name from first and last when there is no full_name", () => {
    const contact = leadContactFromFields([
      { name: "first_name", values: ["Jane"] },
      { name: "last_name", values: ["Doe"] },
    ]);
    expect(contact.name).toBe("Jane Doe");
    expect(contact.phone).toBeNull();
  });

  it("humanizes snake_case keys", () => {
    expect(humanizeMetaKey("lawn_care")).toBe("Lawn care");
    expect(humanizeMetaKey("__")).toBe("");
  });
});

describe("servicesForText", () => {
  it("reads mid-sentence, keeps I and all-caps words, and drops long dashes", () => {
    expect(
      servicesForText(["House wash", "HVAC tune-up", "I need a mow", "Deck \u2014 stain", "  "]),
    ).toEqual(["house wash", "HVAC tune-up", "I need a mow", "deck, stain"]);
  });
});

describe("customer-safe services", () => {
  it("keeps short service names only", () => {
    expect(isCustomerSafeService("which_service?", "Gutter cleaning")).toBe(true);
    expect(isCustomerSafeService("which_service?", "x".repeat(41))).toBe(false);
    expect(isCustomerSafeService("which_service?", "a b c d e f")).toBe(false);
    expect(isCustomerSafeService("do_you_want_recurring_service?", "Weekly")).toBe(false);
    expect(isCustomerSafeService("which_service?", "Yes")).toBe(false);
    expect(isCustomerSafeService("which_service?", "no")).toBe(false);
  });

  it("keeps service-sounding questions that are not about the service out of the text", () => {
    const contact = leadContactFromFields([
      { name: "how_did_you_hear_about_our_services?", values: ["a_friend_told_me"] },
      { name: "do_you_want_recurring_service?", values: ["yes"] },
      { name: "how_often_do_you_need_service?", values: ["every_two_weeks"] },
      { name: "are_you_interested_in_other_services?", values: ["maybe"] },
      {
        name: "what_service_do_you_need?",
        values: ["I need the whole yard cleaned up before the holidays"],
      },
    ]);
    // The owner still sees every answer that names a service question.
    expect(contact.services.length).toBeGreaterThan(0);
    expect(contact.customerServices).toEqual([]);
  });
});

describe("metaLeadAttribution and metaLeadBody", () => {
  it("tags paid Instagram leads with campaign and ad", () => {
    const a = metaLeadAttribution(lead());
    expect(a.utmSource).toBe("instagram");
    expect(a.utmMedium).toBe("paid_social");
    expect(a.utmCampaign).toBe("Signup Test - Nov");
    expect(a.utmContent).toBe("Hey Bill");
  });

  it("falls back to meta for unknown platforms and social for organic", () => {
    const a = metaLeadAttribution(lead({ platform: null, isOrganic: true }));
    expect(a.utmSource).toBe("meta");
    expect(a.utmMedium).toBe("social");
  });

  it("writes one readable line for the Inbox", () => {
    const l = lead();
    expect(metaLeadBody(l, leadContactFromFields(l.fieldData))).toBe(
      'New lead from Meta lead ad "Hey Bill". What\'s your trade? Pressure washing. Do you have a website? Yes. Email: jane@example.com',
    );
  });
});

describe("fetchMetaLead", () => {
  const ok = (data: unknown, status = 200) =>
    vi.fn().mockResolvedValue(new Response(JSON.stringify(data), { status }));

  it("reads the lead fields from the Graph API", async () => {
    const fetchImpl = ok({
      id: "lg_1",
      created_time: "2026-11-16T02:00:00+0000",
      field_data: [{ name: "full_name", values: ["Jane Doe"] }, { name: "bad" }],
      ad_name: "Hey Bill",
      platform: "fb",
      is_organic: false,
    });
    const result = await fetchMetaLead("lg_1", "tok&x", fetchImpl as unknown as typeof fetch);
    expect(result.fieldData).toEqual([
      { name: "full_name", values: ["Jane Doe"] },
      { name: "bad", values: [] },
    ]);
    expect(result.platform).toBe("fb");
    const url = String(fetchImpl.mock.calls[0]![0]);
    expect(url).toContain("/lg_1?fields=");
    // Every Graph call is bounded so the webhook answers Meta in time.
    expect((fetchImpl.mock.calls[0]![1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
    expect(url).toContain("access_token=tok%26x");
  });

  it("marks 5xx and 429 retryable and 4xx permanent, without leaking the token", async () => {
    await expect(
      fetchMetaLead(
        "lg_1",
        "secret-token",
        ok({ error: { code: 2 } }, 503) as unknown as typeof fetch,
      ),
    ).rejects.toMatchObject({ retryable: true });
    const err = await fetchMetaLead(
      "lg_1",
      "secret-token",
      ok({ error: { code: 190 } }, 400) as unknown as typeof fetch,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MetaLeadFetchError);
    expect((err as MetaLeadFetchError).retryable).toBe(false);
    expect((err as Error).message).not.toContain("secret-token");
  });

  it("treats a network failure as retryable", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    await expect(
      fetchMetaLead("lg_1", "t", fetchImpl as unknown as typeof fetch),
    ).rejects.toMatchObject({ retryable: true });
  });
});

describe("fetchMetaFormName", () => {
  it("returns the form's name, or null on any failure", async () => {
    const ok = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ id: "f_1", name: "Spring cleanup" })));
    expect(await fetchMetaFormName("f_1", "t", ok as unknown as typeof fetch)).toBe(
      "Spring cleanup",
    );
    expect(String(ok.mock.calls[0]![0])).toContain("/f_1?fields=name&access_token=t");
    expect((ok.mock.calls[0]![1] as RequestInit).signal).toBeInstanceOf(AbortSignal);

    const down = vi.fn().mockRejectedValue(new Error("ECONNRESET"));
    expect(await fetchMetaFormName("f_1", "t", down as unknown as typeof fetch)).toBeNull();
  });
});

describe("isMetaTestLead", () => {
  const testLeads = (ids: string[], status = 200) =>
    vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify(
            status === 200 ? { data: ids.map((id) => ({ id })) } : { error: { code: 2 } },
          ),
          { status },
        ),
      );

  it("trusts the testing tool's dummy values without a lookup", async () => {
    const fetchImpl = testLeads([]);
    expect(
      await isMetaTestLead(lead(), { isTest: true }, "t", fetchImpl as unknown as typeof fetch),
    ).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never looks up a lead that came from an ad", async () => {
    const fetchImpl = testLeads(["lg_1"]);
    expect(
      await isMetaTestLead(lead(), { isTest: false }, "t", fetchImpl as unknown as typeof fetch),
    ).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("finds an API test lead in the form's test_leads list", async () => {
    const fetchImpl = testLeads(["lg_1"]);
    const noAd = lead({ adId: null });
    expect(
      await isMetaTestLead(noAd, { isTest: false }, "t", fetchImpl as unknown as typeof fetch),
    ).toBe(true);
    expect(String(fetchImpl.mock.calls[0]![0])).toContain("/form_1/test_leads?fields=id");
    expect(
      await isMetaTestLead(
        noAd,
        { isTest: false },
        "t",
        testLeads(["lg_other"]) as unknown as typeof fetch,
      ),
    ).toBe(false);
  });

  it("counts the lead as real on any lookup failure, never retrying for it", async () => {
    const noAd = lead({ adId: null });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const status of [503, 429]) {
      expect(
        await isMetaTestLead(
          noAd,
          { isTest: false },
          "t",
          testLeads([], status) as unknown as typeof fetch,
        ),
      ).toBe(false);
    }
    const timeout = vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    expect(
      await isMetaTestLead(noAd, { isTest: false }, "t", timeout as unknown as typeof fetch),
    ).toBe(false);
    expect(
      await isMetaTestLead(
        noAd,
        { isTest: false },
        "t",
        testLeads([], 403) as unknown as typeof fetch,
      ),
    ).toBe(false);
    warn.mockRestore();
  });
});

describe("the texting box (custom disclaimer checkboxes)", () => {
  it('reads Meta\'s responses: "1" is ticked, an empty string is not', () => {
    expect(
      readDisclaimerResponses([
        { checkbox_key: "optional_1", is_checked: "1" },
        { checkbox_key: "optional_2", is_checked: "" },
        { is_checked: "1" },
        "junk",
      ]),
    ).toEqual([
      { key: "optional_1", checked: true },
      { key: "optional_2", checked: false },
    ]);
    expect(readDisclaimerResponses(undefined)).toEqual([]);
  });

  it("finds the checkbox that asks to text, and no other", () => {
    expect(
      textingBoxKeyFrom([
        { key: "terms", text: "I agree to the terms" },
        { key: "sms_ok", text: "Ridgeline Lawn & Wash can text me about my request" },
      ]),
    ).toBe("sms_ok");
    expect(textingBoxKeyFrom([{ key: "a", text: "I agree to receive SMS updates" }])).toBe("a");
    expect(textingBoxKeyFrom([{ key: "a", text: "Acepto recibir mensajes de texto" }])).toBe("a");
    expect(textingBoxKeyFrom([{ key: "news", text: "Email me the newsletter" }])).toBeNull();
    expect(textingBoxKeyFrom([])).toBeNull();
  });

  it("is null with no texting box, false when left empty or left out", () => {
    expect(textingBoxTicked(null, [{ key: "x", checked: true }])).toBeNull();
    expect(textingBoxTicked("sms_ok", [{ key: "sms_ok", checked: true }])).toBe(true);
    expect(textingBoxTicked("sms_ok", [{ key: "sms_ok", checked: false }])).toBe(false);
    expect(textingBoxTicked("sms_ok", [])).toBe(false);
  });

  it("asks Meta for the disclaimer responses with the lead", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "lg_1",
            field_data: [],
            custom_disclaimer_responses: [{ checkbox_key: "sms_ok", is_checked: "1" }],
          }),
        ),
    );
    const result = await fetchMetaLead("lg_1", "t", fetchImpl as unknown as typeof fetch);
    expect(String((fetchImpl.mock.calls[0] as unknown[])[0])).toContain(
      "custom_disclaimer_responses",
    );
    expect(result.disclaimerResponses).toEqual([{ key: "sms_ok", checked: true }]);
  });
});

describe("formAnswersFromFields (From the form)", () => {
  it("shows every answer but name, phone and email, in the form's order", () => {
    const rows = formAnswersFromFields(
      [
        { name: "full_name", values: ["Marcus Hill"] },
        { name: "phone_number", values: ["+14045550193"] },
        { name: "email", values: ["m@example.com"] },
        { name: "street_address", values: ["48 Wickford Ct"] },
        { name: "zip_code", values: ["30338"] },
        { name: "what_do_you_need_help_with?", values: ["leaf_cleanup"] },
        { name: "anything_we_should_know?", values: ["Big backyard, lots of oaks"] },
      ],
      new Map([["what_do_you_need_help_with?", "What do you need help with?"]]),
    );
    expect(rows).toEqual([
      { question: "Street address", answer: "48 Wickford Ct" },
      { question: "Zip code", answer: "30338" },
      { question: "What do you need help with?", answer: "Leaf cleanup" },
      { question: "Anything we should know?", answer: "Big backyard, lots of oaks" },
    ]);
  });

  it("leaves out Meta's dummy test values and empty answers", () => {
    expect(
      formAnswersFromFields([
        { name: "city", values: ["<test lead: dummy data for city>"] },
        { name: "notes", values: ["  "] },
      ]),
    ).toEqual([]);
  });
});
