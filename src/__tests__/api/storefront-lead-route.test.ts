import { beforeEach, describe, expect, it, vi } from "vitest";

const mockReceiveStorefrontLead = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/receive-storefront-lead", () => ({
  receiveStorefrontLead: mockReceiveStorefrontLead,
}));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function request(body: unknown) {
  return new Request("http://localhost/api/inbox/storefront-lead", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-village-tenant-id": TENANT_ID,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/inbox/storefront-lead", () => {
  beforeEach(() => {
    vi.resetModules();
    mockReceiveStorefrontLead.mockReset().mockResolvedValue({
      ok: true,
      duplicate: false,
      conversationId: "33333333-3333-4333-8333-333333333333",
      taskId: "task-1",
      ownerAlertQueued: true,
      customerReplyQueued: false,
      freeReply: "not_applicable",
    });
  });

  it("accepts photo refs and forwards them to the receive handler", async () => {
    const photoUrl = "https://cdn.example.com/photo.jpg";
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");

    const res = await POST(
      request({
        customerName: "Ada",
        customerPhone: "+15555550100",
        body: "Need help\nPhotos: 1 attached",
        leadId: "44444444-4444-4444-8444-444444444444",
        photoRefs: [{ url: photoUrl, fileKey: "lead-requests/p1/photo.jpg" }],
      }),
    );

    if (!res) throw new Error("Expected route response");
    expect(res.status).toBe(201);
    expect(mockReceiveStorefrontLead).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        photoRefs: [{ url: photoUrl, fileKey: "lead-requests/p1/photo.jpg" }],
      }),
    );
  });

  it("forwards customerEmail when provided", async () => {
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");

    const res = await POST(
      request({
        customerName: "Ada",
        customerPhone: "+15555550100",
        customerEmail: "ada@example.com",
        body: "Need help",
      }),
    );

    if (!res) throw new Error("Expected route response");
    expect(res.status).toBe(201);
    expect(mockReceiveStorefrontLead).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        customerEmail: "ada@example.com",
      }),
    );
  });

  it("forwards the instant quote estimate and SMS consent", async () => {
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");

    const res = await POST(
      request({
        customerName: "Dana",
        customerPhone: "+14045550123",
        body: "Instant quote: $450 to $585.",
        leadId: "44444444-4444-4444-8444-444444444444",
        instantQuote: { estimate: "$450 to $585", services: ["house siding", "driveway"] },
        consentSms: true,
      }),
    );

    if (!res) throw new Error("Expected route response");
    expect(res.status).toBe(201);
    expect(mockReceiveStorefrontLead).toHaveBeenCalledWith(
      expect.objectContaining({
        instantQuote: { estimate: "$450 to $585", services: ["house siding", "driveway"] },
        consentSms: true,
      }),
    );
  });

  it("rejects an empty instant quote estimate", async () => {
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");

    const res = await POST(
      request({
        customerName: "Dana",
        customerPhone: "+14045550123",
        body: "Instant quote",
        instantQuote: { estimate: "  " },
      }),
    );

    if (!res) throw new Error("Expected route response");
    expect(res.status).toBe(400);
    expect(mockReceiveStorefrontLead).not.toHaveBeenCalled();
  });

  const lead = {
    customerName: "Dana",
    customerPhone: "+14045550123",
    body: "Need a quote",
    leadId: "44444444-4444-4444-8444-444444444444",
  };

  it("answers 200 for a lead that was already recorded", async () => {
    mockReceiveStorefrontLead.mockResolvedValue({
      ok: true,
      duplicate: true,
      conversationId: "c",
      taskId: "t",
      ownerAlertQueued: true,
      customerReplyQueued: false,
      freeReply: "not_applicable",
    });
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");

    const res = await POST(request(lead));

    expect(res.status).toBe(200);
  });

  it("answers 503 when the owner alert is not safely queued, so the app retries", async () => {
    mockReceiveStorefrontLead.mockResolvedValue({
      ok: false,
      reason: "owner_alert_queue_failed",
      retryable: true,
    });
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");

    const res = await POST(request(lead));

    expect(res.status).toBe(503);
    await expect(res.json()).resolves.toEqual({
      ok: false,
      reason: "owner_alert_queue_failed",
      retryable: true,
    });
  });

  it("answers 422 for a lead that can never be delivered as sent", async () => {
    mockReceiveStorefrontLead.mockResolvedValue({
      ok: false,
      reason: "invalid_phone",
      retryable: false,
    });
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");

    const res = await POST(request(lead));

    expect(res.status).toBe(422);
  });

  it("answers 500 with a retryable reason when something throws", async () => {
    mockReceiveStorefrontLead.mockRejectedValue(new Error("db down"));
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");

    const res = await POST(request(lead));

    expect(res.status).toBe(500);
    await expect(res.json()).resolves.toMatchObject({ ok: false, retryable: true });
  });
});

describe("POST /api/inbox/storefront-lead structured lead details", () => {
  beforeEach(() => {
    vi.resetModules();
    mockReceiveStorefrontLead.mockReset().mockResolvedValue({
      ok: true,
      conversationId: "33333333-3333-4333-8333-333333333333",
      taskId: "task-1",
      smsSent: true,
    });
  });

  const base = {
    customerName: "Sarah Mitchell",
    customerPhone: "+14045550142",
    body: "Instant quote: $450 to $585.",
    leadId: "44444444-4444-4444-8444-444444444444",
  };

  it("parses and forwards leadDetails", async () => {
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");
    const res = await POST(
      request({
        ...base,
        leadDetails: {
          service: "house wash, 2 stories",
          estimate: { lowCents: 45000, highCents: 58500 },
          source: { kind: "ad", label: "Instagram ad", campaign: "spring-house-wash" },
          address: { line1: "742 Ponce de Leon Ave NE", city: "Atlanta" },
        },
      }),
    );
    expect(res.status).toBe(201);
    expect(mockReceiveStorefrontLead).toHaveBeenCalledWith(
      expect.objectContaining({
        leadDetails: expect.objectContaining({
          service: "house wash, 2 stories",
          estimate: { lowCents: 45000, highCents: 58500 },
          source: { kind: "ad", label: "Instagram ad", campaign: "spring-house-wash" },
        }),
      }),
    );
  });

  it("keeps the lead when leadDetails is malformed", async () => {
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");
    const res = await POST(request({ ...base, leadDetails: "not an object" }));
    expect(res.status).toBe(201);
    expect(mockReceiveStorefrontLead).toHaveBeenCalledWith(
      expect.objectContaining({ leadDetails: null }),
    );
  });

  it("passes null for old payloads without leadDetails", async () => {
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");
    await POST(request(base));
    expect(mockReceiveStorefrontLead).toHaveBeenCalledWith(
      expect.objectContaining({ leadDetails: null }),
    );
  });

  it("forwards textingHeld only when the customer may not be texted", async () => {
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");
    const base = {
      customerName: "Owen Bell",
      customerPhone: "+14045550128",
      body: "New lead from Meta lead ad",
      requestReceived: { services: [] },
      textingHeld: "not_ticked",
    };
    await POST(request({ ...base, consentSms: false }));
    expect(mockReceiveStorefrontLead.mock.calls[0]![0]).toMatchObject({ textingHeld: "not_ticked" });
    await POST(request({ ...base, consentSms: true }));
    expect(mockReceiveStorefrontLead.mock.calls[1]![0].textingHeld).toBeUndefined();
    await POST(request({ ...base, consentSms: false, textingHeld: "box_unknown" }));
    expect(mockReceiveStorefrontLead.mock.calls[2]![0]).toMatchObject({ textingHeld: "box_unknown" });
  });

  it("forwards the provider lead id, for a held lead's link to its sheet", async () => {
    const { POST } = await import("@/app/api/inbox/storefront-lead/route");
    const providerLeadId = "8b0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";
    await POST(
      request({
        customerName: "Owen Bell",
        customerPhone: "+14045550128",
        body: "New lead from Meta lead ad",
        consentSms: false,
        textingHeld: "not_ticked",
        providerLeadId,
      }),
    );
    expect(mockReceiveStorefrontLead.mock.calls.at(-1)![0]).toMatchObject({ providerLeadId });
    const bad = await POST(
      request({ customerName: "O", customerPhone: "+14045550128", body: "x", providerLeadId: "nope" }),
    );
    expect(bad.status).toBe(400);
  });
});

