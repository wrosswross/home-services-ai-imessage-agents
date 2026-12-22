// The dashboard's Send (Needs You "Approve & send", thread sends)
// goes through the inbox proxy, which marks it owner-requested server-side,
// whatever the client sent.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mockGetClaims = vi.hoisted(() => vi.fn());
vi.mock("@/records/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({ auth: { getClaims: mockGetClaims } })),
}));
vi.mock("@/records/lib/prisma", () => ({ prisma: { providerProfile: { findUnique: vi.fn() } } }));

import { proxyToComms } from "@/records/lib/comms/server";
import { prisma } from "@/records/lib/prisma";
import { NextRequest } from "next/server";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

const req = (body: string | null) =>
  new NextRequest("http://localhost/api/inbox/invoices/inv1/send", {
    method: "POST",
    ...(body !== null ? { headers: { "content-type": "application/json" }, body } : {}),
  });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("COMMS_INTERNAL_SECRET", "0123456789abcdef0123456789abcdef");
  vi.stubEnv("COMMS_API_URL", "https://comms.example");
  mockGetClaims.mockResolvedValue({
    data: { claims: { sub: "user-1", app_metadata: { provider_profile_id: TENANT_ID } } },
    error: null,
  });
  vi.mocked(prisma.providerProfile.findUnique).mockResolvedValue({ id: TENANT_ID } as never);
});

describe("proxyToComms mergeJson", () => {
  it("adds ownerRequested to an empty Approve & send body", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await proxyToComms(req("{}"), "/api/inbox/invoices/inv1/send", { mergeJson: { ownerRequested: true } });
    const init = fetchMock.mock.calls[0]![1];
    expect(JSON.parse(String(init.body))).toEqual({ ownerRequested: true });
  });

  it("keeps the client's fields and the server's flag wins", async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await proxyToComms(req(JSON.stringify({ channels: ["sms"], ownerRequested: false })), "/x", {
      mergeJson: { ownerRequested: true },
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toEqual({ channels: ["sms"], ownerRequested: true });
  });
});
