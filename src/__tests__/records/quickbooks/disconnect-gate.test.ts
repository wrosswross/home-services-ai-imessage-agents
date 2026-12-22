// @vitest-environment node

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The real guard (auth.ts) and gate (rollout.ts) run here; only the database,
// the session and the QuickBooks calls are stand-ins.
const h = vi.hoisted(() => ({
  profileFind: vi.fn(),
  connectionFind: vi.fn(),
  getClaims: vi.fn(),
  profileId: vi.fn(),
  disconnect: vi.fn(),
  getView: vi.fn(),
  startSending: vi.fn(),
  fetchAccounts: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: h.profileFind },
    quickBooksConnection: { findUnique: h.connectionFind },
  },
}));
vi.mock("@/records/lib/auth/claims", () => ({
  getAuthClaims: h.getClaims,
  requireProviderProfileId: h.profileId,
}));
vi.mock("@/records/lib/quickbooks/connection", () => ({
  disconnectQuickBooks: h.disconnect,
  getQuickBooksView: h.getView,
  startSending: h.startSending,
}));
vi.mock("@/records/lib/quickbooks/api", () => ({ fetchQboPickAccounts: h.fetchAccounts }));

import { DELETE as disconnectRoute, GET as viewRoute } from "@/app/api/quickbooks/connection/route";
import { POST as startRoute } from "@/app/api/quickbooks/connection/start/route";

const PROFILE = "4f0c6a6e-7a0b-4c3e-9d6f-1a2b3c4d5e6f";

const startReq = () =>
  new NextRequest("https://village.example.com/api/quickbooks/connection/start", {
    method: "POST",
    body: JSON.stringify({ syncFrom: "2026-11-01", depositAccountId: "1", incomeAccountId: "2" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  h.getClaims.mockResolvedValue({ userId: "u1", claims: {} });
  h.profileId.mockResolvedValue(PROFILE);
  h.profileFind.mockResolvedValue({
    id: PROFILE,
    tier: "SCALE",
    planSource: null,
    timezone: "America/New_York",
  });
  h.connectionFind.mockResolvedValue({ id: "conn1" });
  h.disconnect.mockResolvedValue({ ok: true });
  h.getView.mockResolvedValue({ state: "reconnect" });
  vi.stubEnv("QBO_PROVIDER_PROFILE_IDS", PROFILE);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Disconnect after QuickBooks is turned off for the business", () => {
  it("off the allowlist with a connection: Disconnect still revokes", async () => {
    vi.stubEnv("QBO_PROVIDER_PROFILE_IDS", "");
    const res = await disconnectRoute();
    expect(res.status).toBe(200);
    expect(h.disconnect).toHaveBeenCalledWith(PROFILE);
  });

  it("left Pro with a connection: Disconnect still revokes", async () => {
    h.profileFind.mockResolvedValue({
      id: PROFILE,
      tier: "GROWTH",
      planSource: null,
      timezone: "America/New_York",
    });
    const res = await disconnectRoute();
    expect(res.status).toBe(200);
    expect(h.disconnect).toHaveBeenCalledWith(PROFILE);
  });

  it("off with no connection row: still a 404, nothing revoked", async () => {
    vi.stubEnv("QBO_PROVIDER_PROFILE_IDS", "");
    h.connectionFind.mockResolvedValue(null);
    expect((await disconnectRoute()).status).toBe(404);
    expect(h.disconnect).not.toHaveBeenCalled();
  });

  it("signed out: 401, nothing revoked", async () => {
    h.getClaims.mockResolvedValue(null);
    expect((await disconnectRoute()).status).toBe(401);
    expect(h.disconnect).not.toHaveBeenCalled();
  });

  it("every other QuickBooks route keeps the gate, connection or not", async () => {
    vi.stubEnv("QBO_PROVIDER_PROFILE_IDS", "");
    expect((await viewRoute()).status).toBe(404);
    expect((await startRoute(startReq())).status).toBe(404);
    expect(h.getView).not.toHaveBeenCalled();
    expect(h.startSending).not.toHaveBeenCalled();
  });

  it("on for the business: Disconnect works without reading the connection row", async () => {
    expect((await disconnectRoute()).status).toBe(200);
    expect(h.connectionFind).not.toHaveBeenCalled();
  });
});
