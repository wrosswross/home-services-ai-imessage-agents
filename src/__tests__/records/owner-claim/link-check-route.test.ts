import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeVillageBodyHmac,
  VILLAGE_SIGNATURE_HEADER,
  VILLAGE_TIMESTAMP_HEADER,
} from "@/records/lib/jobs/internal-hmac";

const loadLinkCheck = vi.fn();
const listLinkChecksDue = vi.fn();
const issueClaimForOwner = vi.fn();

vi.mock("@/records/lib/jobs/internal-secret", () => ({
  getVillageCommsSharedSecret: () => "s".repeat(32),
}));
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com/" }));
vi.mock("@/records/lib/owner-claim/link-check", () => ({
  loadLinkCheck: (...a: unknown[]) => loadLinkCheck(...a),
  listLinkChecksDue: (...a: unknown[]) => listLinkChecksDue(...a),
}));
vi.mock("@/records/lib/owner-claim/claim", () => {
  class OwnerClaimError extends Error {
    constructor(
      message: string,
      readonly code: string,
      readonly status: number,
    ) {
      super(message);
    }
  }
  return { OwnerClaimError, issueClaimForOwner: (...a: unknown[]) => issueClaimForOwner(...a) };
});

const secret = "s".repeat(32);
const PROFILE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const PATH = "/api/internal/comms/link-check";

function signed(body: Record<string, unknown>) {
  const rawBody = JSON.stringify(body);
  const timestamp = String(Date.now());
  return new Request(`http://localhost${PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VILLAGE_TIMESTAMP_HEADER]: timestamp,
      [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac(secret, timestamp, rawBody),
    },
    body: rawBody,
  }) as never;
}

beforeEach(() => vi.clearAllMocks());

describe("POST /api/internal/comms/link-check", () => {
  it("rejects an unsigned request", async () => {
    const { POST } = await import("@/app/api/internal/comms/link-check/route");
    const res = await POST(
      new Request(`http://localhost${PATH}`, {
        method: "POST",
        body: JSON.stringify({ action: "send_claim_link", providerProfileId: PROFILE }),
      }) as never,
    );
    expect(res.status).toBe(401);
    expect(issueClaimForOwner).not.toHaveBeenCalled();
  });

  it("returns the link check for the signed provider", async () => {
    loadLinkCheck.mockResolvedValue({ stage: "needs_traffic" });
    const { POST } = await import("@/app/api/internal/comms/link-check/route");
    const res = await POST(signed({ action: "status", providerProfileId: PROFILE }));
    expect(res.status).toBe(200);
    expect(loadLinkCheck).toHaveBeenCalledWith(PROFILE);
    expect(await res.json()).toEqual({ stage: "needs_traffic" });
  });

  it("404s an unknown provider", async () => {
    loadLinkCheck.mockResolvedValue(null);
    const { POST } = await import("@/app/api/internal/comms/link-check/route");
    const res = await POST(signed({ action: "status", providerProfileId: PROFILE }));
    expect(res.status).toBe(404);
  });

  it("returns a full claim URL and the owner's number to send it to", async () => {
    issueClaimForOwner.mockResolvedValue({
      token: "t".repeat(32),
      expiresAt: new Date("2026-12-03T12:00:00Z"),
      slug: "eg-landscaping",
      phoneE164: "+19091000001",
    });
    const { POST } = await import("@/app/api/internal/comms/link-check/route");
    const res = await POST(
      signed({
        action: "send_claim_link",
        providerProfileId: PROFILE,
        expectedPhoneE164: "+19091000001",
      }),
    );
    expect(issueClaimForOwner).toHaveBeenCalledWith({
      providerProfileId: PROFILE,
      expectedPhoneE164: "+19091000001",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      claimUrl: `https://village.example.com/claim/${"t".repeat(32)}`,
      pageUrl: "https://village.example.com/s/eg-landscaping",
      expiresAt: "2026-12-03T12:00:00.000Z",
      phoneE164: "+19091000001",
    });
  });

  it("passes claim refusals through with their code", async () => {
    const { OwnerClaimError } = await import("@/records/lib/owner-claim/claim");
    issueClaimForOwner.mockRejectedValue(
      new (OwnerClaimError as unknown as new (m: string, c: string, s: number) => Error)(
        "Already claimed",
        "already_signed_in",
        409,
      ),
    );
    const { POST } = await import("@/app/api/internal/comms/link-check/route");
    const res = await POST(signed({ action: "send_claim_link", providerProfileId: PROFILE }));
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "Already claimed", code: "already_signed_in" });
  });

  it("lists owners due for a nudge", async () => {
    listLinkChecksDue.mockResolvedValue([{ providerProfileId: PROFILE, stage: "needs_claim" }]);
    const { POST } = await import("@/app/api/internal/comms/link-check/route");
    const res = await POST(signed({ action: "due", limit: 50 }));
    expect(res.status).toBe(200);
    expect(listLinkChecksDue.mock.calls[0]?.[1]).toBe(50);
    expect(await res.json()).toEqual({
      due: [{ providerProfileId: PROFILE, stage: "needs_claim" }],
    });
  });
});
