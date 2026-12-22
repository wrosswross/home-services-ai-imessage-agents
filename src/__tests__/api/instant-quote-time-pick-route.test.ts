import { beforeEach, describe, expect, it, vi } from "vitest";

const mockReceive = vi.hoisted(() => vi.fn());
vi.mock("@/lib/instant-quote/receive-time-pick", () => ({
  receiveInstantQuoteTimePick: mockReceive,
}));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const LEAD_ID = "44444444-4444-4444-8444-444444444444";

function request(body: unknown, headers: Record<string, string> = { "x-village-tenant-id": TENANT_ID }) {
  return new Request("http://localhost/api/inbox/instant-quote-time-pick", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

const BODY = {
  leadId: LEAD_ID,
  scheduledAt: "2026-10-27T09:00:00.000Z",
  label: "Tuesday at 9 AM",
  customerName: "Dana",
  customerPhone: "4045550123",
  estimate: "$450 to $585",
};

describe("POST /api/inbox/instant-quote-time-pick", () => {
  beforeEach(() => {
    vi.resetModules();
    mockReceive.mockReset().mockResolvedValue({
      ok: true,
      duplicate: false,
      providerNotified: true,
      taskId: "task-1",
    });
  });

  it("hands the pick to the receiver under the signed tenant", async () => {
    const { POST } = await import("@/app/api/inbox/instant-quote-time-pick/route");
    const res = await POST(request(BODY));
    expect(res.status).toBe(201);
    expect(mockReceive).toHaveBeenCalledWith({ tenantId: TENANT_ID, ...BODY });
  });

  it("answers 200 for a repeat and 404 when the thread is unknown", async () => {
    const { POST } = await import("@/app/api/inbox/instant-quote-time-pick/route");
    mockReceive.mockResolvedValueOnce({ ok: true, duplicate: true, providerNotified: false, taskId: null });
    expect((await POST(request(BODY))).status).toBe(200);
    mockReceive.mockResolvedValueOnce({ ok: false, reason: "conversation_not_found" });
    expect((await POST(request(BODY))).status).toBe(404);
  });

  it("answers 200 with the standing hold when the pick became a change request", async () => {
    const { POST } = await import("@/app/api/inbox/instant-quote-time-pick/route");
    const held = { scheduledAt: "2026-10-28T13:00:00.000Z", label: "Wednesday at 1 PM" };
    mockReceive.mockResolvedValueOnce({
      ok: true,
      duplicate: false,
      providerNotified: true,
      taskId: "task-1",
      changeRequested: true,
      heldTime: held,
    });
    const res = await POST(request(BODY));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ changeRequested: true, heldTime: held });
  });

  it("rejects bad bodies and unauthenticated calls", async () => {
    const { POST } = await import("@/app/api/inbox/instant-quote-time-pick/route");
    expect((await POST(request({ ...BODY, scheduledAt: "tuesday" }))).status).toBe(400);
    expect((await POST(request({ ...BODY, leadId: "nope" }))).status).toBe(400);
    expect((await POST(request(BODY, {}))).status).toBe(401);
    expect(mockReceive).not.toHaveBeenCalled();
  });
});
