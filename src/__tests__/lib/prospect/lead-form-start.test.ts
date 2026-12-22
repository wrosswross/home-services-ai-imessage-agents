import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  actorFind: vi.fn(),
  actorCreate: vi.fn(),
  convFind: vi.fn(),
  convCreate: vi.fn(),
  partCreate: vi.fn(),
  loadFacts: vi.fn(),
  mergeFacts: vi.fn(),
  gate: vi.fn(),
  sender: vi.fn(),
  send: vi.fn(),
  persist: vi.fn(),
  writeKeyword: vi.fn(),
  getState: vi.fn(),
  draft: vi.fn(),
  updateDraft: vi.fn(),
  track: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: m.actorFind, create: m.actorCreate },
    conversation: { findUnique: m.convFind, create: m.convCreate },
    conversationParticipant: { create: m.partCreate },
  },
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({ loadCollectedFacts: m.loadFacts, mergeCollectedFacts: m.mergeFacts }));
vi.mock("@/lib/suppression/sms", () => ({ gateOutboundSmsSend: m.gate }));
vi.mock("@/lib/delivery/sms-sender", () => ({ getSmsSenderAddress: m.sender }));
vi.mock("@/lib/delivery/sms-link-preview", () => ({ blooioSendSmsPreferLinkPreview: m.send }));
vi.mock("@/lib/delivery/customer-group-opener", () => ({ persistOutboundGroupMessage: m.persist }));
vi.mock("@/lib/first-session/state", () => ({
  FIRST_SESSION_WEB_START_FACT_KEY: "__first_session_web_start",
  getFirstSessionState: m.getState,
  writeFirstSessionAdKeyword: m.writeKeyword,
}));
vi.mock("@/lib/prospect/draft", () => ({ getOrCreateSignupDraft: m.draft, updateSignupDraft: m.updateDraft }));
vi.mock("@/lib/prospect/track", () => ({ trackProspectEvent: m.track }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { leadFormStartTexts, planLeadFormStart, startLeadFormThread } from "@/lib/prospect/lead-form-start";

const PHONE = "+14045550142";
const SHARED = "+14041000005";

beforeEach(() => {
  vi.clearAllMocks();
  m.actorFind.mockResolvedValue(null);
  m.actorCreate.mockResolvedValue({ id: "actor-1", kind: "homeowner" });
  m.convFind.mockResolvedValue(null);
  m.convCreate.mockResolvedValue({ id: "conv-1", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm" });
  m.loadFacts.mockResolvedValue({});
  m.getState.mockResolvedValue(null);
  m.gate.mockResolvedValue({ allowed: true });
  m.sender.mockResolvedValue(SHARED);
  m.send.mockResolvedValueOnce({ status: "accepted", messageSid: "sid-1" }).mockResolvedValueOnce({ status: "accepted", messageSid: "sid-2" });
  m.draft.mockResolvedValue({ id: "draft-1", firstName: null });
  m.track.mockResolvedValue(undefined);
});

describe("leadFormStartTexts", () => {
  it("is a real conversation opener, not a keyword menu, and never claims saved progress", () => {
    const [link, question] = leadFormStartTexts("Jake");
    expect(link).toBe(
      "Hey Jake, it's Village. Here's the link to your free lead form, so you can finish it anytime: https://village.example.com/lead-form",
    );
    expect(question).toBe("What kind of work do you do?");
    expect(link).not.toMatch(/left off|reply [A-Z]{2,}/i);
  });

  it("speaks their language and links the form in it", () => {
    const [es, esQ] = leadFormStartTexts("José", "es");
    expect(es).toContain("Hola José, soy Village.");
    expect(es).toContain("https://village.example.com/es/lead-form");
    expect(esQ).toBe("¿Qué tipo de trabajo haces?");
    const [ru] = leadFormStartTexts("", "ru");
    expect(ru).toMatch(/^Привет! Это Village\./);
    expect(ru).toContain("https://village.example.com/ru/lead-form");
  });

  it("leaves the name out when the app dropped it", () => {
    expect(leadFormStartTexts("")[0]).toMatch(/^Hey, it's Village\./);
  });
});

describe("startLeadFormThread", () => {
  it("opens the shared-line thread so the reply lands in it, marks it a lead form owner, and sends two texts", async () => {
    const result = await startLeadFormThread({ firstName: "Jake", phoneE164: PHONE });
    expect(result).toEqual({ status: "sent", conversationId: "conv-1" });
    expect(m.convCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: VILLAGE_HOUSE_TENANT_ID,
          mode: "homeowner_dm",
          blooioSid: `${PHONE}_${SHARED}`,
        }),
      }),
    );
    expect(m.writeKeyword).toHaveBeenCalledWith("conv-1", "LEAD_FORM");
    expect(m.mergeFacts).toHaveBeenCalledWith("conv-1", { __first_session_web_start: true });
    expect(m.updateDraft).toHaveBeenCalledWith(expect.anything(), { firstName: "Jake" });
    expect(m.send).toHaveBeenCalledTimes(2);
    expect(m.send.mock.calls[0]![0]).toMatchObject({ fromPhoneE164: SHARED, toPhoneE164: PHONE, idempotencyKey: "lead-form-start:conv-1:0" });
    expect(m.persist).toHaveBeenCalledTimes(2);
    expect(m.mergeFacts).toHaveBeenCalledWith("conv-1", expect.objectContaining({ __lead_form_start_sent_at: expect.any(String) }));
  });

  it("only sends the link into a thread they already started, and never resets it", async () => {
    m.convFind.mockResolvedValue({ id: "conv-1", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", linkedProviderProfileId: null });
    m.getState.mockResolvedValue("awaiting_join_business");
    m.send.mockReset().mockResolvedValue({ status: "accepted", messageSid: "sid-1" });
    expect((await startLeadFormThread({ firstName: "Jake", phoneE164: PHONE })).status).toBe("sent");
    expect(m.send).toHaveBeenCalledTimes(1);
    expect(m.writeKeyword).not.toHaveBeenCalled();
    expect(m.convCreate).not.toHaveBeenCalled();
  });

  it("stays out of a thread tied to one provider", async () => {
    m.convFind.mockResolvedValue({ id: "conv-2", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", linkedProviderProfileId: "pp-1" });
    expect(await planLeadFormStart(PHONE)).toEqual({
      ok: false,
      reason: "thread_not_house_intake",
      providerProfileId: "pp-1",
    });
  });

  it("sends once per thread", async () => {
    m.convFind.mockResolvedValue({ id: "conv-1", tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", linkedProviderProfileId: null });
    m.loadFacts.mockResolvedValue({ __lead_form_start_sent_at: "2026-11-18T20:00:00Z" });
    expect(await startLeadFormThread({ firstName: "Jake", phoneE164: PHONE })).toEqual({ status: "skipped", reason: "already_sent" });
    expect(m.send).not.toHaveBeenCalled();
  });

  it("leaves existing Village owners alone", async () => {
    m.actorFind.mockResolvedValue({ id: "actor-9", kind: "provider" });
    expect(await startLeadFormThread({ firstName: "Jake", phoneE164: PHONE })).toEqual({ status: "skipped", reason: "not_a_prospect" });
    expect(m.send).not.toHaveBeenCalled();
  });

  it("respects STOP and other suppression", async () => {
    m.gate.mockResolvedValue({ allowed: false, reason: "sms_suppressed: opted_out" });
    expect((await startLeadFormThread({ firstName: "Jake", phoneE164: PHONE })).status).toBe("skipped");
    expect(m.send).not.toHaveBeenCalled();
  });

  it("doesn't record a start when the first text fails, so a retry can send it", async () => {
    m.send.mockReset().mockResolvedValue({ status: "failed", messageSid: "", error: "blooio_down" });
    await expect(startLeadFormThread({ firstName: "Jake", phoneE164: PHONE })).rejects.toThrow("blooio_down");
    expect(m.mergeFacts).not.toHaveBeenCalledWith("conv-1", expect.objectContaining({ __lead_form_start_sent_at: expect.anything() }));
  });
});
