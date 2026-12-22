import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/records/lib/jobs/internal-hmac";

vi.mock("server-only", () => ({}));
vi.mock("@/records/lib/jobs/internal-secret", () => ({
  getVillageCommsSharedSecret: () => "s".repeat(32),
}));

type Doc = { id: string; status: string; usageCountedAt: Date | null; customerName: string };
const db = vi.hoisted(() => ({
  profile: { userId: "user-1" } as { userId: string } | null,
  quote: null as unknown,
  invoice: null as unknown,
}));
const quoteFind = vi.fn(async (_args: unknown) => db.quote as Doc | null);
const invoiceFind = vi.fn(async (_args: unknown) => db.invoice as Doc | null);
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: async () => db.profile },
    quote: { findFirst: (a: unknown) => quoteFind(a) },
    invoice: { findFirst: (a: unknown) => invoiceFind(a) },
  },
}));
vi.mock("@/records/lib/tier/provider-access", () => ({
  getProviderPlanAccess: async () => ({ tier: "FREE", planSource: null }),
}));
const claim = vi.fn();
vi.mock("@/records/lib/billing/document-usage", () => ({
  claimDocumentUsageOnSend: (a: unknown) => claim(a),
}));

const PROFILE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const DOC = "11111111-2222-4333-8444-555555555555";
const URL = "http://localhost/api/internal/comms/document-usage";

function signed(body: Record<string, unknown>) {
  const rawBody = JSON.stringify(body);
  const timestamp = String(Date.now());
  return new Request(URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VILLAGE_TIMESTAMP_HEADER]: timestamp,
      [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac("s".repeat(32), timestamp, rawBody),
    },
    body: rawBody,
  }) as never;
}

const draft = (): Doc => ({ id: DOC, status: "draft", usageCountedAt: null, customerName: "Dana" });

beforeEach(() => {
  vi.clearAllMocks();
  db.profile = { userId: "user-1" };
  db.quote = draft();
  db.invoice = draft();
  claim.mockResolvedValue({ ok: true });
});

describe("POST /api/internal/comms/document-usage", () => {
  it("rejects an unsigned request", async () => {
    const { POST } = await import("@/app/api/internal/comms/document-usage/route");
    const res = await POST(
      new Request(URL, {
        method: "POST",
        body: JSON.stringify({ providerProfileId: PROFILE, kind: "quote", documentId: DOC }),
      }) as never,
    );
    expect(res.status).toBe(401);
    expect(claim).not.toHaveBeenCalled();
  });

  it("counts a draft quote and allows the send", async () => {
    const { POST } = await import("@/app/api/internal/comms/document-usage/route");
    const res = await POST(signed({ providerProfileId: PROFILE, kind: "quote", documentId: DOC }));
    expect(await res.json()).toEqual({ allowed: true });
    expect(claim).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "quote",
        providerProfileId: PROFILE,
        access: { tier: "FREE", planSource: null },
      }),
    );
    // The document is looked up for this owner only.
    expect(quoteFind).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: DOC, providerProfileId: PROFILE } }),
    );
  });

  it("refuses past the limit with the count and the reset date", async () => {
    const { POST } = await import("@/app/api/internal/comms/document-usage/route");
    claim.mockResolvedValue({
      ok: false,
      upgrade: {
        reason: "invoice_cap",
        used: 5,
        included: 5,
        resetsOn: "2026-12-01T00:00:00.000Z",
      },
    });
    const res = await POST(
      signed({ providerProfileId: PROFILE, kind: "invoice", documentId: DOC }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      allowed: false,
      used: 5,
      included: 5,
      resetsOn: "2026-12-01T00:00:00.000Z",
    });
    expect(invoiceFind).toHaveBeenCalled();
  });

  it("lets a document that already went out through without counting", async () => {
    const { POST } = await import("@/app/api/internal/comms/document-usage/route");
    db.quote = { ...draft(), status: "sent" };
    const res = await POST(signed({ providerProfileId: PROFILE, kind: "quote", documentId: DOC }));
    expect(await res.json()).toEqual({ allowed: true });
    expect(claim).not.toHaveBeenCalled();
  });

  it("404s for another owner's document or a missing profile", async () => {
    const { POST } = await import("@/app/api/internal/comms/document-usage/route");
    db.quote = null;
    const missingDoc = await POST(
      signed({ providerProfileId: PROFILE, kind: "quote", documentId: DOC }),
    );
    expect(missingDoc.status).toBe(404);
    db.profile = null;
    const missingProfile = await POST(
      signed({ providerProfileId: PROFILE, kind: "quote", documentId: DOC }),
    );
    expect(missingProfile.status).toBe(404);
    expect(claim).not.toHaveBeenCalled();
  });

  it("rejects a malformed body", async () => {
    const { POST } = await import("@/app/api/internal/comms/document-usage/route");
    const res = await POST(signed({ providerProfileId: PROFILE, kind: "receipt", documentId: DOC }));
    expect(res.status).toBe(400);
  });
});
