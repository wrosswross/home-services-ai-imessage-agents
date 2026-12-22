import { createHash } from "node:crypto";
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
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com/" }));

type Row = {
  id: string;
  tokenHash: string;
  providerProfileId: string;
  action: string;
  source: string;
  expiresAt: Date;
  usedAt: Date | null;
};
const rows = vi.hoisted(() => [] as Row[]);
const profileUpdate = vi.fn();
const db = vi.hoisted(() => ({
  connected: null as unknown,
  plan: { tier: "FREE", planSource: null as string | null },
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    billingLink: {
      create: async ({ data }: { data: Omit<Row, "id" | "usedAt"> }) => {
        const row = { id: `bl-${rows.length + 1}`, usedAt: null, ...data };
        rows.push(row);
        return row;
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => {
        const row = rows.find((r) => r.tokenHash === where.tokenHash);
        return row
          ? { ...row, providerProfile: { userId: "user-1", businessName: "Oak Street Wash" } }
          : null;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = rows.find((r) => r.id === where.id)!;
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: string; usedAt: null };
        data: Partial<Row>;
      }) => {
        const row = rows.find((r) => r.id === where.id && r.usedAt === null);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    providerProfile: {
      findUnique: async () => ({ userId: "user-1" }),
      update: (...a: unknown[]) => profileUpdate(...a),
    },
    connectedAccount: { findUnique: async () => db.connected },
  },
}));
vi.mock("@/records/lib/tier/provider-access", () => ({ getProviderPlanAccess: async () => db.plan }));
vi.mock("@/records/lib/tier/beta", () => ({
  isBetaMode: () => false,
  isBetaPlanSource: (v: string | null) => v === "beta",
}));
vi.mock("@/records/lib/usage-cycle", () => ({
  ensureUsageCycleCurrentFor: async () => ({ usageCycleStart: new Date("2026-11-01T00:00:00Z") }),
}));
const ensureConnect = vi.fn();
vi.mock("@/records/lib/stripe/ensure-connect-account", () => ({
  ensureConnectAccount: (...a: unknown[]) => ensureConnect(...a),
}));
const startCheckout = vi.fn();
vi.mock("@/records/lib/billing/plan-checkout", () => ({
  startPlanCheckout: (...a: unknown[]) => startCheckout(...a),
}));
const portal = vi.fn();
vi.mock("@/records/lib/stripe", () => ({
  stripeClient: { billingPortal: { sessions: { create: (...a: unknown[]) => portal(...a) } } },
}));

const PROFILE = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const tokenOf = (url: string) => url.split("/billing/")[1]!;

beforeEach(() => {
  rows.length = 0;
  vi.clearAllMocks();
  db.connected = null;
  db.plan = { tier: "FREE", planSource: null };
});

describe("billing links", () => {
  it("keeps only a hash of the token and builds a /billing link", async () => {
    const { createBillingLink } = await import("@/records/lib/billing/links");
    const { url } = await createBillingLink({
      providerProfileId: PROFILE,
      action: "lite",
      source: "comms_agent",
    });
    expect(url.startsWith("https://village.example.com/billing/")).toBe(true);
    const token = tokenOf(url);
    expect(rows[0]!.tokenHash).toBe(createHash("sha256").update(token).digest("hex"));
    expect(JSON.stringify(rows)).not.toContain(token);
  });

  it("expires after a day", async () => {
    const { createBillingLink, findBillingLink } = await import("@/records/lib/billing/links");
    const now = new Date("2026-11-13T12:00:00Z");
    const { url } = await createBillingLink({
      providerProfileId: PROFILE,
      action: "lite",
      source: "t",
      now,
    });
    expect((await findBillingLink(tokenOf(url), new Date("2026-11-14T11:00:00Z"))).ok).toBe(true);
    expect(await findBillingLink(tokenOf(url), new Date("2026-11-14T12:00:01Z"))).toEqual({
      ok: false,
      reason: "expired",
    });
  });

  it("rejects junk tokens without a lookup", async () => {
    const { findBillingLink } = await import("@/records/lib/billing/links");
    expect(await findBillingLink("../../etc")).toEqual({ ok: false, reason: "not_found" });
  });

  it("opens Stripe checkout for Lite and lets an abandoned checkout be retried", async () => {
    const { createBillingLink, findBillingLink } = await import("@/records/lib/billing/links");
    const { redeemBillingLink } = await import("@/records/lib/billing/redeem-link");
    ensureConnect.mockResolvedValue({ ok: true, accountId: "acct_1" });
    startCheckout.mockResolvedValue({
      kind: "redirect",
      url: "https://checkout.stripe.com/x",
      tier: "GROWTH",
    });
    const { url } = await createBillingLink({
      providerProfileId: PROFILE,
      action: "lite",
      source: "t",
    });
    const found = await findBillingLink(tokenOf(url));
    if (!found.ok) throw new Error("expected link");
    const out = await redeemBillingLink(found.link, { returnBase: "https://x/billing/t" });
    expect(out).toEqual({ kind: "redirect", url: "https://checkout.stripe.com/x" });
    expect(startCheckout).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", stripeAccountId: "acct_1", tier: "GROWTH" }),
    );
    expect((await findBillingLink(tokenOf(url))).ok).toBe(true);
  });

  it("never charges a beta account or an Apple-billed one", async () => {
    const { createBillingLink, findBillingLink } = await import("@/records/lib/billing/links");
    const { redeemBillingLink } = await import("@/records/lib/billing/redeem-link");
    const { url } = await createBillingLink({
      providerProfileId: PROFILE,
      action: "pro",
      source: "t",
    });
    const found = await findBillingLink(tokenOf(url));
    if (!found.ok) throw new Error("expected link");
    db.plan = { tier: "FREE", planSource: "beta" };
    expect(await redeemBillingLink(found.link, { returnBase: "r" })).toEqual({
      kind: "notice",
      notice: "betaComplimentary",
    });
    db.plan = { tier: "GROWTH", planSource: "apple" };
    expect(await redeemBillingLink(found.link, { returnBase: "r" })).toEqual({
      kind: "notice",
      notice: "appleBilled",
    });
    expect(startCheckout).not.toHaveBeenCalled();
  });

  it("opens the card portal once, and only with a subscription", async () => {
    const { createBillingLink, findBillingLink } = await import("@/records/lib/billing/links");
    const { redeemBillingLink } = await import("@/records/lib/billing/redeem-link");
    db.plan = { tier: "GROWTH", planSource: "stripe" };
    const { url } = await createBillingLink({
      providerProfileId: PROFILE,
      action: "update_card",
      source: "t",
    });
    const first = await findBillingLink(tokenOf(url));
    if (!first.ok) throw new Error("expected link");

    expect(await redeemBillingLink(first.link, { returnBase: "r" })).toEqual({
      kind: "notice",
      notice: "noCardYet",
    });

    db.connected = { stripeAccountId: "acct_1", subscription: { id: "sub" } };
    portal.mockResolvedValue({ url: "https://billing.stripe.com/p" });
    expect(await redeemBillingLink(first.link, { returnBase: "r" })).toEqual({
      kind: "redirect",
      url: "https://billing.stripe.com/p",
    });
    expect(await findBillingLink(tokenOf(url))).toEqual({ ok: false, reason: "used" });
    // A second tap racing the first can't open another portal.
    expect(await redeemBillingLink(first.link, { returnBase: "r" })).toEqual({
      kind: "notice",
      notice: "linkUsed",
    });
    expect(portal).toHaveBeenCalledTimes(1);
  });

  it("turns on pay-per-task with the picked limit, and refuses Free", async () => {
    const { createBillingLink, findBillingLink } = await import("@/records/lib/billing/links");
    const { redeemBillingLink } = await import("@/records/lib/billing/redeem-link");
    const { url } = await createBillingLink({
      providerProfileId: PROFILE,
      action: "usage_overage",
      source: "t",
    });
    const found = await findBillingLink(tokenOf(url));
    if (!found.ok) throw new Error("expected link");
    expect(await redeemBillingLink(found.link, { returnBase: "r", limitCents: 2500 })).toEqual({
      kind: "notice",
      notice: "noOverageOnPlan",
    });
    db.plan = { tier: "GROWTH", planSource: "stripe" };
    expect(await redeemBillingLink(found.link, { returnBase: "r", limitCents: 777 })).toEqual({
      kind: "notice",
      notice: "unavailable",
    });
    expect(await redeemBillingLink(found.link, { returnBase: "r", limitCents: 2500 })).toEqual({
      kind: "notice",
      notice: "overageOn",
    });
    expect(profileUpdate).toHaveBeenCalledWith({
      where: { id: PROFILE },
      data: {
        vinnyOverageAcceptedFor: new Date("2026-11-01T00:00:00Z"),
        vinnyOverageLimitCents: 2500,
      },
    });
  });
});

function signed(body: Record<string, unknown>) {
  const rawBody = JSON.stringify(body);
  const timestamp = String(Date.now());
  return new Request("http://localhost/api/internal/comms/billing-links", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [VILLAGE_TIMESTAMP_HEADER]: timestamp,
      [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac("s".repeat(32), timestamp, rawBody),
    },
    body: rawBody,
  }) as never;
}

describe("POST /api/internal/comms/billing-links", () => {
  it("rejects an unsigned request", async () => {
    const { POST } = await import("@/app/api/internal/comms/billing-links/route");
    const res = await POST(
      new Request("http://localhost/api/internal/comms/billing-links", {
        method: "POST",
        body: JSON.stringify({ providerProfileId: PROFILE, action: "lite" }),
      }) as never,
    );
    expect(res.status).toBe(401);
    expect(rows).toHaveLength(0);
  });

  it("mints a Lite link for a Free owner", async () => {
    const { POST } = await import("@/app/api/internal/comms/billing-links/route");
    const res = await POST(signed({ providerProfileId: PROFILE, action: "lite" }));
    const body = (await res.json()) as { available: boolean; url: string; currentPlan: string };
    expect(body.available).toBe(true);
    expect(body.currentPlan).toBe("Free");
    expect(body.url).toContain("/billing/");
    expect(rows[0]).toMatchObject({
      providerProfileId: PROFILE,
      action: "lite",
      source: "comms_agent",
    });
  });

  it("explains instead of minting a link that can't help", async () => {
    const { POST } = await import("@/app/api/internal/comms/billing-links/route");
    db.plan = { tier: "GROWTH", planSource: "stripe" };
    const res = await POST(signed({ providerProfileId: PROFILE, action: "lite" }));
    expect(await res.json()).toMatchObject({
      available: false,
      reason: "They are already on Lite.",
    });
    db.plan = { tier: "FREE", planSource: null };
    const card = await POST(signed({ providerProfileId: PROFILE, action: "update_card" }));
    expect(await card.json()).toMatchObject({ available: false });
    expect(rows).toHaveLength(0);
  });
});
