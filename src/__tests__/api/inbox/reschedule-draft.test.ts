import { beforeEach, describe, expect, it, vi } from "vitest";

const mockLoad = vi.hoisted(() => vi.fn());
const mockSend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/reschedule-draft", () => ({
  loadInboxRescheduleDraft: mockLoad,
  sendInboxRescheduleDraft: mockSend,
  isInboxRescheduleDraftError: (value: { ok?: false }) => value?.ok === false,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/env", () => ({
  env: { NODE_ENV: "test", COMMS_INTERNAL_SECRET: undefined },
}));

import { GET, POST } from "@/app/api/inbox/reschedule-draft/route";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";

function authed(url: string, init?: RequestInit) {
  return new Request(url, {
    ...init,
    headers: {
      ...(init?.headers ?? {}),
      "X-Village-Tenant-Id": TENANT_ID,
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/inbox/reschedule-draft", () => {
  it("rejects an unauthenticated request", async () => {
    const res = await GET(new Request("http://localhost/api/inbox/reschedule-draft"));
    expect(res).toBeDefined();
    expect(res!.status).toBe(401);
  });

  it("returns the stored draft and conversation id", async () => {
    mockLoad.mockResolvedValueOnce({
      requestId: REQUEST_ID,
      conversationId: "33333333-3333-4333-8333-333333333333",
      draftText: "Hi, this is Drew from Pro Wash.",
      jobDayId: "44444444-4444-4444-8444-444444444444",
      status: "pending",
      pendingOpener: true,
      customerPhoneE164: "+14045550999",
    });

    const res = await GET(
      authed(`http://localhost/api/inbox/reschedule-draft?requestId=${REQUEST_ID}`),
    );
    expect(res).toBeDefined();
    expect(res!.status).toBe(200);
    const body = await res!.json();
    expect(body.conversationId).toBe("33333333-3333-4333-8333-333333333333");
    expect(body.draftText).toContain("Drew");
    expect(mockLoad).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });
  });

  it("does not accept a caller phone override on the query string", async () => {
    mockLoad.mockResolvedValueOnce({
      requestId: REQUEST_ID,
      conversationId: "33333333-3333-4333-8333-333333333333",
      draftText: "Hi, this is Drew from Pro Wash.",
      jobDayId: "44444444-4444-4444-8444-444444444444",
      status: "pending",
      pendingOpener: true,
      customerPhoneE164: "+14045550999",
    });

    const res = await GET(
      authed(
        `http://localhost/api/inbox/reschedule-draft?requestId=${REQUEST_ID}&customerPhoneE164=%2B14045550000`,
      ),
    );
    expect(res).toBeDefined();
    expect(res!.status).toBe(200);
    expect(mockLoad).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });
    expect(mockLoad.mock.calls[0]?.[0]).not.toHaveProperty("customerPhoneE164");
  });
});

describe("POST /api/inbox/reschedule-draft", () => {
  it("sends by request id only", async () => {
    mockSend.mockResolvedValueOnce({
      requestId: REQUEST_ID,
      conversationId: "33333333-3333-4333-8333-333333333333",
      draftText: "Hi, this is Drew from Pro Wash.",
      jobDayId: "44444444-4444-4444-8444-444444444444",
      status: "pending",
      pendingOpener: false,
      customerPhoneE164: "+14045550999",
      sent: true,
      messageSid: "sid-1",
    });

    const res = await POST(
      authed("http://localhost/api/inbox/reschedule-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ requestId: REQUEST_ID }),
      }),
    );
    expect(res).toBeDefined();
    expect(res!.status).toBe(200);
    expect(mockSend).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });
  });

  it("ignores a customerPhoneE164 field on the POST body", async () => {
    mockSend.mockResolvedValueOnce({
      requestId: REQUEST_ID,
      conversationId: "33333333-3333-4333-8333-333333333333",
      draftText: "Hi, this is Drew from Pro Wash.",
      jobDayId: "44444444-4444-4444-8444-444444444444",
      status: "pending",
      pendingOpener: false,
      customerPhoneE164: "+14045550999",
      sent: true,
      messageSid: "sid-1",
    });

    const res = await POST(
      authed("http://localhost/api/inbox/reschedule-draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: REQUEST_ID,
          customerPhoneE164: "+14045550000",
        }),
      }),
    );
    expect(res).toBeDefined();
    expect(res!.status).toBe(200);
    expect(mockSend).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      requestId: REQUEST_ID,
    });
    expect(mockSend.mock.calls[0]?.[0]).not.toHaveProperty("customerPhoneE164");
  });
});
