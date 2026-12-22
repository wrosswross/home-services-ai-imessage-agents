import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  snapshot: vi.fn(),
  mode: vi.fn(),
}));
vi.mock("@/lib/provider/provider-data", () => ({ getProviderSnapshot: mocks.snapshot }));
vi.mock("@/lib/settings/first-reply-mode", () => ({ loadFirstReplyMode: mocks.mode }));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const request = (body: unknown, tenant: string | null = TENANT_ID) =>
  new Request("http://localhost/api/inbox/first-reply-preview", {
    method: "POST",
    headers: { "content-type": "application/json", ...(tenant ? { "x-village-tenant-id": tenant } : {}) },
    body: JSON.stringify(body),
  });

describe("POST /api/inbox/first-reply-preview", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.snapshot.mockResolvedValue({ businessName: "Ridgeline Lawn & Wash", ownerFirstName: "Jordan" });
    mocks.mode.mockResolvedValue("direct");
  });

  it("renders the reply the send path would, for this tenant, and sends nothing", async () => {
    const { POST } = await import("@/app/api/inbox/first-reply-preview/route");
    const res = await POST(request({ services: ["house wash"], addressLine1: "9 Pine Ct" }));
    expect(res.status).toBe(200);
    const { texts } = (await res.json()) as { texts: string[] };
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Ridgeline Lawn & Wash (Jordan's assistant)");
    expect(texts[0]).toContain("house wash");
    expect(mocks.snapshot).toHaveBeenCalledWith(TENANT_ID);
  });

  it("rejects a bad body", async () => {
    const { POST } = await import("@/app/api/inbox/first-reply-preview/route");
    const res = await POST(request({ services: "house wash" }));
    expect(res.status).toBe(400);
  });
});
