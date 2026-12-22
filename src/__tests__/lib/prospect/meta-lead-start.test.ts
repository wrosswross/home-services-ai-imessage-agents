import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  actorFind: vi.fn(),
  actorCreate: vi.fn(),
  convFind: vi.fn(),
  convCreate: vi.fn(),
  partCreate: vi.fn(),
  eventCreate: vi.fn(),
  loadFacts: vi.fn(),
  mergeFacts: vi.fn(),
  gate: vi.fn(),
  sender: vi.fn(),
  send: vi.fn(),
  persist: vi.fn(),
  writeKeyword: vi.fn(),
  writeState: vi.fn(),
  getState: vi.fn(),
  draft: vi.fn(),
  updateDraft: vi.fn(),
  track: vi.fn(),
  providerCustomers: vi.fn(),
  businessNames: vi.fn(),
  textFounder: vi.fn(),
  leadActivity: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: m.actorFind, create: m.actorCreate },
    conversation: { findUnique: m.convFind, create: m.convCreate },
    conversationParticipant: { create: m.partCreate },
    conversationEvent: { create: m.eventCreate },
  },
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({ loadCollectedFacts: m.loadFacts, mergeCollectedFacts: m.mergeFacts }));
vi.mock("@/lib/suppression/sms", () => ({ gateOutboundSmsSend: m.gate }));
vi.mock("@/lib/delivery/sms-sender", () => ({ getSmsSenderAddress: m.sender }));
vi.mock("@/lib/channels/blooio/adapter", () => ({ blooioAdapter: { send: m.send } }));
vi.mock("@/lib/delivery/sms-link-preview", () => ({ blooioSendSmsPreferLinkPreview: vi.fn() }));
vi.mock("@/lib/delivery/customer-group-opener", () => ({ persistOutboundGroupMessage: m.persist }));
vi.mock("@/lib/first-session/state", () => ({
  FIRST_SESSION_WEB_START_FACT_KEY: "__first_session_web_start",
  FIRST_SESSION_META_LEAD_FACT_KEY: "__first_session_meta_lead",
  getFirstSessionState: m.getState,
  writeFirstSessionAdKeyword: m.writeKeyword,
  writeFirstSessionState: m.writeState,
}));
vi.mock("@/lib/prospect/draft", () => ({
  getOrCreateSignupDraft: m.draft,
  updateSignupDraft: m.updateDraft,
  signupDraftServices: (d: { services?: string[] | null }) => d.services ?? [],
}));
vi.mock("@/lib/prospect/track", () => ({ trackProspectEvent: m.track }));
vi.mock("@/lib/inbox/backfill-provider-link", () => ({
  findProviderCustomerIds: m.providerCustomers,
  loadBusinessNames: m.businessNames,
}));
vi.mock("@/lib/provider/text-founder", () => ({ textFounderMetaLead: m.textFounder }));
vi.mock("@/lib/leads/lead-activity", () => ({ queueLeadActivity: m.leadActivity }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import {
  alertFounderMetaLead,
  isInstantMetaLead,
  isMetaLeadTooOld,
  metaLeadFirstText,
  metaLeadSendAt,
  metaLeadFounderText,
  startMetaLeadThread,
  type MetaLeadStartInput,
} from "@/lib/prospect/meta-lead-start";

const PHONE = "+14045550142";
const SHARED = "+14041000005";
const ACCOUNT = "8b1c2d3e-4f50-4a6b-9c7d-0e1f2a3b4c5d";
const CREATED = "2026-12-03T15:00:00.000Z";

const input = (over: Partial<MetaLeadStartInput> = {}): MetaLeadStartInput => ({
  firstName: "Jane",
  contactName: "Jane Doe",
  phoneE164: PHONE,
  platform: "fb",
  leadCreatedAt: CREATED,
  receivedVia: "webhook",
  adminAccountId: ACCOUNT,
  tooOld: false,
  trade: "Pressure washing",
  businessName: "Shine Up Wash",
  area: "Marietta",
  state: "GA",
  answers: [{ question: "What service does your business offer?", answer: "Pressure washing" }],
  ...over,
});

const at = (minutesAfterCreated: number) => () =>
  new Date(Date.parse(CREATED) + minutesAfterCreated * 60_000);

beforeEach(() => {
  vi.clearAllMocks();
  m.actorFind.mockResolvedValue(null);
  m.actorCreate.mockResolvedValue({ id: "actor-1" });
  m.convFind.mockResolvedValue(null);
  m.convCreate.mockResolvedValue({ id: "conv-1" });
  m.loadFacts.mockResolvedValue({});
  m.getState.mockResolvedValue(null);
  m.gate.mockResolvedValue({ allowed: true });
  m.sender.mockResolvedValue(SHARED);
  m.send.mockResolvedValue({ status: "accepted", messageSid: "sid-1" });
  m.draft.mockResolvedValue({ id: "draft-1", firstName: null, businessName: null, serviceArea: null, services: [] });
  m.track.mockResolvedValue(undefined);
  m.providerCustomers.mockResolvedValue([]);
  m.businessNames.mockResolvedValue(new Map());
  m.textFounder.mockResolvedValue({ status: "sent" });
});

describe("metaLeadFirstText", () => {
  const KEYWORD_ASK = /(?:reply|text|send)\s+["'“]?(?!STOP|START)[A-Z]{2,}\b/i;

  it("is Avery's approved copy, instant and late", () => {
    expect(metaLeadFirstText({ firstName: "Jane", platform: "fb", instant: true })).toBe(
      "Hi Jane, it's Village. Thanks for your interest on Facebook just now. Do you want access to the app, or would a quick call with our founder, Avery, be more helpful?",
    );
    expect(metaLeadFirstText({ firstName: "Jane", platform: "fb", instant: false })).toBe(
      "Hi Jane, it's Village. Thanks for your interest on Facebook. Do you want access to the app, or would a quick call with our founder, Avery, be more helpful?",
    );
  });

  it("says Hi there with no safe name, and Instagram for ig", () => {
    const text = metaLeadFirstText({ firstName: "  ", platform: "ig", instant: false });
    expect(text).toMatch(/^Hi there, it's Village\. Thanks for your interest on Instagram\./);
  });

  it("asks one question, with no dashes and no keyword ask", () => {
    for (const platform of ["fb", "ig"] as const) {
      for (const instant of [true, false]) {
        const text = metaLeadFirstText({ firstName: "Jane", platform, instant });
        expect(text).not.toMatch(/[–—]/);
        expect(text).not.toMatch(KEYWORD_ASK);
        expect(text.split("?")).toHaveLength(2);
      }
    }
  });
});

describe("timing", () => {
  it('says "just now" only for a webhook lead within 15 minutes', () => {
    const sentAt = (min: number) => at(min)();
    expect(isInstantMetaLead({ receivedVia: "webhook", leadCreatedAt: CREATED, sentAt: sentAt(2) })).toBe(true);
    expect(isInstantMetaLead({ receivedVia: "webhook", leadCreatedAt: CREATED, sentAt: sentAt(15) })).toBe(true);
    expect(isInstantMetaLead({ receivedVia: "webhook", leadCreatedAt: CREATED, sentAt: sentAt(16) })).toBe(false);
    expect(isInstantMetaLead({ receivedVia: "sweep", leadCreatedAt: CREATED, sentAt: sentAt(2) })).toBe(false);
    expect(isInstantMetaLead({ receivedVia: "webhook", leadCreatedAt: null, sentAt: sentAt(2) })).toBe(false);
  });

  it("is too old past 24 hours", () => {
    expect(isMetaLeadTooOld(CREATED, at(24 * 60)())).toBe(false);
    expect(isMetaLeadTooOld(CREATED, at(24 * 60 + 1)())).toBe(true);
    expect(isMetaLeadTooOld(null, at(90 * 24 * 60)())).toBe(false);
  });

  it("waits for 8am where they are when an older lead turns up in quiet hours", () => {
    // 10pm Eastern on Dec 3 is 03:00Z Dec 4; 8am Eastern is 13:00Z.
    const night = new Date("2026-12-04T03:00:00Z");
    const old = { receivedVia: "webhook" as const, leadCreatedAt: "2026-12-04T02:00:00Z" };
    expect(metaLeadSendAt({ ...old, state: "GA" }, night).toISOString()).toBe("2026-12-04T13:00:00.000Z");
    expect(metaLeadSendAt({ ...old, state: null }, night).toISOString()).toBe("2026-12-04T13:00:00.000Z");
    // 7pm Pacific is not quiet there.
    expect(metaLeadSendAt({ ...old, state: "CA" }, night).toISOString()).toBe(night.toISOString());
    expect(metaLeadSendAt({ ...old, state: "California" }, night).toISOString()).toBe(night.toISOString());
    const noon = new Date("2026-12-03T17:00:00Z");
    expect(metaLeadSendAt({ ...old, state: "GA" }, noon)).toEqual(noon);
    // A sweep lead at night waits too, however new.
    const swept = { receivedVia: "sweep" as const, leadCreatedAt: "2026-12-04T02:58:00Z", state: null };
    expect(metaLeadSendAt(swept, night).toISOString()).toBe("2026-12-04T13:00:00.000Z");
  });

  it("answers a lead who just filled out the form at any hour", () => {
    // 10:41pm Central (11:41pm Eastern), two minutes after they submitted.
    const night = new Date("2026-12-04T04:43:00Z");
    const fresh = { receivedVia: "webhook" as const, leadCreatedAt: "2026-12-04T04:41:00Z" };
    expect(metaLeadSendAt({ ...fresh, state: null }, night)).toEqual(night);
    expect(metaLeadSendAt({ ...fresh, state: "TX" }, night)).toEqual(night);
    // Past 15 minutes it is no longer fresh, and waits for 8am Eastern.
    const later = new Date("2026-12-04T04:57:00Z");
    expect(metaLeadSendAt({ ...fresh, state: null }, later).toISOString()).toBe("2026-12-04T13:00:00.000Z");
  });
});

describe("startMetaLeadThread", () => {
  it("opens the house thread, hands it to the prospect agent, seeds the draft, and sends one text", async () => {
    const result = await startMetaLeadThread(input(), { now: at(3) });
    expect(result).toEqual({ status: "sent", conversationId: "conv-1", instant: true });
    expect(m.convCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: VILLAGE_HOUSE_TENANT_ID,
          mode: "homeowner_dm",
          blooioSid: `${PHONE}_${SHARED}`,
        }),
      }),
    );
    expect(m.writeKeyword).toHaveBeenCalledWith("conv-1", "META_LEAD");
    expect(m.mergeFacts).toHaveBeenCalledWith("conv-1", {
      __first_session_meta_lead: {
        platform: "fb",
        adminAccountId: ACCOUNT,
        answers: [{ question: "What service does your business offer?", answer: "Pressure washing" }],
        mirrorProviderProfileId: null,
      },
    });
    expect(m.updateDraft).toHaveBeenCalledWith(expect.anything(), {
      firstName: "Jane",
      businessName: "Shine Up Wash",
      services: ["Pressure washing"],
      serviceArea: "Marietta",
    });
    expect(m.send).toHaveBeenCalledTimes(1);
    expect(m.send.mock.calls[0]![0]).toMatchObject({
      fromPhoneE164: SHARED,
      toPhoneE164: PHONE,
      idempotencyKey: "meta-lead-start:conv-1",
      body: expect.stringContaining("on Facebook just now."),
    });
    expect(m.mergeFacts).toHaveBeenCalledWith("conv-1", { __meta_lead_start_sent_at: expect.any(String) });
    expect(m.persist).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "conv-1", messageSid: "sid-1" }));
    expect(m.eventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        conversationId: "conv-1",
        summary: "Started from a Facebook lead ad",
      }),
    });
    // No board copy, so nothing goes to a provider's lead record.
    expect(m.leadActivity).not.toHaveBeenCalled();
  });

  describe("with a copy on Avery's Leads board", () => {
    const MIRROR = "5f0e1d2c-3b4a-4958-8776-655443322110";

    it("isn't skipped for being a customer of the board's account, and moves that card", async () => {
      m.providerCustomers.mockResolvedValue([MIRROR]);
      const result = await startMetaLeadThread(input({ mirrorProviderProfileId: MIRROR }), { now: at(3) });
      expect(result).toEqual({ status: "sent", conversationId: "conv-1", instant: true });
      expect(m.mergeFacts).toHaveBeenCalledWith("conv-1", {
        __first_session_meta_lead: expect.objectContaining({ mirrorProviderProfileId: MIRROR }),
      });
      expect(m.leadActivity).toHaveBeenCalledWith({
        tenantId: MIRROR,
        phoneE164: PHONE,
        items: [
          {
            direction: "outbound",
            by: "vinny",
            text: expect.stringContaining("it's Village"),
            at: at(3)().toISOString(),
            key: "meta-lead-start:conv-1",
          },
        ],
      });
    });

    it("is still skipped as another business's customer", async () => {
      m.providerCustomers.mockResolvedValue([MIRROR, "pp-2"]);
      const result = await startMetaLeadThread(input({ mirrorProviderProfileId: MIRROR }), { now: at(3) });
      expect(result).toMatchObject({ status: "skipped", reason: "thread_not_house_intake", providerProfileId: "pp-2" });
      expect(m.send).not.toHaveBeenCalled();
      expect(m.leadActivity).not.toHaveBeenCalled();
    });

    it("an event queued before the board copy existed still counts the account as theirs", async () => {
      m.providerCustomers.mockResolvedValue([MIRROR]);
      const result = await startMetaLeadThread(input(), { now: at(3) });
      expect(result).toMatchObject({ status: "skipped", providerProfileId: MIRROR });
    });
  });

  it("uses the late copy for a sweep lead, a late webhook lead, and a text held for quiet hours", async () => {
    await startMetaLeadThread(input({ receivedVia: "sweep" }), { now: at(1) });
    await startMetaLeadThread(input(), { now: at(20) });
    await startMetaLeadThread(input(), { now: at(1), heldForQuietHours: true });
    for (const call of m.send.mock.calls) {
      expect(call[0].body).toContain("Thanks for your interest on Facebook. Do you");
    }
  });

  it("never replaces what the draft already has", async () => {
    m.draft.mockResolvedValue({
      id: "draft-1",
      firstName: "Janet",
      businessName: "Old Name",
      serviceArea: "Atlanta",
      services: ["Lawn care"],
    });
    await startMetaLeadThread(input(), { now: at(1) });
    expect(m.updateDraft).not.toHaveBeenCalled();
  });

  it("keeps the keyword of a thread they started, and still hands it to the prospect agent", async () => {
    m.convFind.mockResolvedValue({ id: "conv-1", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", linkedProviderProfileId: null });
    m.getState.mockResolvedValue("awaiting_join_business");
    await startMetaLeadThread(input(), { now: at(1) });
    expect(m.writeKeyword).not.toHaveBeenCalled();
    expect(m.writeState).toHaveBeenCalledWith("conv-1", "prospect");
    expect(m.convCreate).not.toHaveBeenCalled();
  });

  it("throws when the text didn't go, so the job retries, and records no start", async () => {
    m.send.mockResolvedValue({ status: "failed", messageSid: "", error: "blooio_down" });
    await expect(startMetaLeadThread(input(), { now: at(1) })).rejects.toThrow("blooio_down");
    expect(m.mergeFacts).not.toHaveBeenCalledWith("conv-1", expect.objectContaining({ __meta_lead_start_sent_at: expect.anything() }));
  });
});

describe("skipped leads text Avery, never the lead", () => {
  const cases: Array<[string, () => void, string]> = [
    ["an owner", () => m.actorFind.mockResolvedValue({ id: "a", kind: "provider" }), "already an owner"],
    ["crew", () => m.actorFind.mockResolvedValue({ id: "a", kind: "crew" }), "already crew on Village"],
    ["a parent", () => m.actorFind.mockResolvedValue({ id: "a", kind: "parent" }), "already a parent contact on Village"],
    [
      "another provider's customer (their thread)",
      () => {
        m.convFind.mockResolvedValue({ id: "conv-9", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", linkedProviderProfileId: "pp-1" });
        m.businessNames.mockResolvedValue(new Map([["pp-1", "Reed Lawn"]]));
      },
      "already a customer of Reed Lawn",
    ],
    [
      "another provider's customer (their records)",
      () => {
        m.providerCustomers.mockResolvedValue(["pp-2"]);
        m.businessNames.mockResolvedValue(new Map([["pp-2", "Pure Pressure"]]));
      },
      "already a customer of Pure Pressure",
    ],
    [
      "already texted",
      () => {
        m.convFind.mockResolvedValue({ id: "conv-1", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", linkedProviderProfileId: null });
        m.loadFacts.mockResolvedValue({ __meta_lead_start_sent_at: "2026-12-03T15:01:00Z" });
      },
      "Village already texted them",
    ],
    ["STOP", () => m.gate.mockResolvedValue({ allowed: false, reason: "sms_suppressed" }), "they texted STOP before"],
  ];

  it.each(cases)("%s", async (_label, arrange, why) => {
    arrange();
    const outcome = await startMetaLeadThread(input(), { now: at(1) });
    expect(outcome.status).toBe("skipped");
    await alertFounderMetaLead(input(), outcome, new Date("2026-12-03T15:01:00Z"));
    expect(m.send).not.toHaveBeenCalled();
    expect(m.textFounder).toHaveBeenCalledWith({
      leadKey: `${ACCOUNT}:2026-12-03`,
      platform: "fb",
      conversationId: null,
      body: `New Facebook lead: Jane Doe, (404) 555-0142, Pressure washing. Village didn't text them: ${why}.`,
      summary: expect.any(String),
    });
  });

  it("too old: Avery only", async () => {
    await alertFounderMetaLead(input(), { status: "too_old" });
    expect(m.textFounder.mock.calls[0]![0].body).toBe(
      "New Facebook lead: Jane Doe, (404) 555-0142, Pressure washing. Village didn't text them: too old to text.",
    );
  });

  it("a text that never went tells Avery to reach out", async () => {
    await alertFounderMetaLead(input(), { status: "send_failed" });
    expect(m.textFounder.mock.calls[0]![0].body).toBe(
      "New Facebook lead: Jane Doe, (404) 555-0142, Pressure washing. Village didn't text them: the text didn't go through, so please reach out.",
    );
  });

  it("a texted lead tells Avery Village asked app or call, on the thread", async () => {
    await alertFounderMetaLead(input({ platform: "ig", trade: null }), { status: "sent", conversationId: "conv-1", instant: true });
    expect(m.textFounder).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        body: "New Instagram lead: Jane Doe, (404) 555-0142. Village texted them app or call.",
      }),
    );
  });
});

describe("metaLeadFounderText", () => {
  it("has no dashes", () => {
    const text = metaLeadFounderText({ platform: "fb", contactName: null, phoneE164: PHONE, trade: null, skippedBecause: null });
    expect(text).toBe("New Facebook lead: No name, (404) 555-0142. Village texted them app or call.");
    expect(text).not.toMatch(/[–—]/);
  });
});
