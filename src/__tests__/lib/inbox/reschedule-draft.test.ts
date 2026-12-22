import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFetchDraft = vi.hoisted(() => vi.fn());
const mockEnsure = vi.hoisted(() => vi.fn());
const mockSend = vi.hoisted(() => vi.fn());
const mockLink = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/calendar/village-reschedule", () => ({
  fetchVillageRescheduleDraft: mockFetchDraft,
  isVillageRescheduleError: (value: { ok?: false }) => value?.ok === false,
}));

vi.mock("@/lib/delivery/customer-group-opener", () => ({
  ensureCustomerGroupWithoutSend: mockEnsure,
  sendApprovedCustomerGroupDraft: mockSend,
}));

vi.mock("@/lib/calendar/reschedule-request-context", () => ({
  linkRescheduleRequest: mockLink,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: mockQueryRaw },
}));

import {
  loadInboxRescheduleDraft,
  sendInboxRescheduleDraft,
} from "@/lib/inbox/reschedule-draft";

const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const JOB_DAY_ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.clearAllMocks();
  mockFetchDraft.mockResolvedValue({
    requestId: REQUEST_ID,
    draftText: "Hi, this is Drew from Pro Wash.",
    jobDayId: JOB_DAY_ID,
    status: "pending",
  });
  mockQueryRaw.mockResolvedValue([{ customer_phone: "+14045550999" }]);
  mockEnsure.mockResolvedValue({
    chatId: "+14045550999",
    conversationId: "conv-1",
    isGroup: true,
    fromPhoneE164: "+14041000005",
    pendingOpener: true,
  });
  mockLink.mockResolvedValue(undefined);
  mockSend.mockResolvedValue({ ok: true, messageSid: "sid-1" });
});

describe("loadInboxRescheduleDraft", () => {
  it("loads the Village draft by request id and ensures the group without sending", async () => {
    const result = await loadInboxRescheduleDraft({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
    });

    expect(result).toMatchObject({
      conversationId: "conv-1",
      draftText: "Hi, this is Drew from Pro Wash.",
      pendingOpener: true,
    });
    expect(mockFetchDraft).toHaveBeenCalledWith({
      providerProfileId: "tenant-1",
      requestId: REQUEST_ID,
    });
    expect(mockEnsure).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      customerPhoneE164: "+14045550999",
    });
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockLink).toHaveBeenCalledWith(
      "conv-1",
      expect.objectContaining({ requestId: REQUEST_ID, jobDayId: JOB_DAY_ID }),
    );
  });

  it("returns 409 when the JobDay has no customer phone and does not send", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ customer_phone: null }]);

    const result = await loadInboxRescheduleDraft({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
    });

    expect(result).toEqual({
      ok: false,
      status: 409,
      error: "Customer phone is required to open the group",
    });
    expect(mockEnsure).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe("sendInboxRescheduleDraft", () => {
  it("sends the stored Village draft rather than a client-supplied body", async () => {
    const result = await sendInboxRescheduleDraft({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
    });

    expect(result).toMatchObject({ sent: true, messageSid: "sid-1" });
    expect(mockSend).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
      customerPhoneE164: "+14045550999",
      conversationId: "conv-1",
      draftText: "Hi, this is Drew from Pro Wash.",
    });
  });

  it("returns 409 when the customer is SMS-suppressed", async () => {
    mockSend.mockResolvedValueOnce({ ok: false, messageSid: "", error: "sms_suppressed" });

    const result = await sendInboxRescheduleDraft({
      tenantId: "tenant-1",
      requestId: REQUEST_ID,
    });

    expect(result).toEqual({
      ok: false,
      status: 409,
      error: "sms_suppressed",
    });
  });
});
