import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  auth: vi.fn(),
  plan: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@/lib/inbox/api-handler", () => ({ requireInboxTenant: m.auth }));
vi.mock("@/lib/inngest", () => ({ inngest: { send: m.send, createFunction: vi.fn(() => ({})) } }));
vi.mock("@/lib/prospect/meta-lead-start", async () => {
  const actual = await vi.importActual<typeof import("@/lib/prospect/meta-lead-start")>(
    "@/lib/prospect/meta-lead-start",
  );
  return { ...actual, planMetaLeadStart: m.plan };
});

import { POST } from "@/app/api/prospect/meta-lead-start/route";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";

const ACCOUNT = "8b1c2d3e-4f50-4a6b-9c7d-0e1f2a3b4c5d";

const body = (over: Record<string, unknown> = {}) => ({
  firstName: "Jane",
  contactName: "Jane Doe",
  phoneE164: "(404) 555-0142",
  platform: "fb",
  leadCreatedAt: new Date(Date.now() - 60_000).toISOString(),
  receivedVia: "webhook",
  adminAccountId: ACCOUNT,
  trade: "Pressure washing",
  answers: [{ question: "Trade", answer: "Pressure washing" }],
  ...over,
});

const post = (b: unknown) =>
  POST(new Request("http://localhost/api/prospect/meta-lead-start", { method: "POST", body: JSON.stringify(b) }));

beforeEach(() => {
  vi.clearAllMocks();
  m.auth.mockReturnValue({ tenantId: VILLAGE_HOUSE_TENANT_ID });
  m.plan.mockResolvedValue({ ok: true });
  m.send.mockResolvedValue(undefined);
});

describe("POST /api/prospect/meta-lead-start", () => {
  it("only takes the house tenant's signed call", async () => {
    m.auth.mockReturnValue({ tenantId: "11111111-1111-4111-8111-111111111111" });
    expect((await post(body())).status).toBe(403);
    expect(m.send).not.toHaveBeenCalled();
  });

  it("queues one start per number per day, with the phone normalized", async () => {
    const res = await post(body());
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ willText: true });
    const day = new Date().toISOString().slice(0, 10);
    expect(m.send).toHaveBeenCalledWith({
      name: "comms/meta-lead.started",
      id: `meta-lead-start:+14045550142:${day}`,
      data: expect.objectContaining({
        phoneE164: "+14045550142",
        firstName: "Jane",
        platform: "fb",
        receivedVia: "webhook",
        adminAccountId: ACCOUNT,
        tooOld: false,
      }),
    });
  });

  it("passes the board copy's account to the checks and the job", async () => {
    const mirror = "5f0e1d2c-3b4a-4958-8776-655443322110";
    await post(body({ mirrorProviderProfileId: mirror }));
    expect(m.plan).toHaveBeenCalledWith("+14045550142", { mirrorProviderProfileId: mirror });
    expect(m.send.mock.calls[0]![0].data).toMatchObject({ mirrorProviderProfileId: mirror });

    vi.clearAllMocks();
    m.plan.mockResolvedValue({ ok: true });
    await post(body());
    expect(m.plan).toHaveBeenCalledWith("+14045550142", { mirrorProviderProfileId: null });
  });

  it("says why it won't text, and still queues Avery's alert", async () => {
    m.plan.mockResolvedValue({ ok: false, reason: "not_a_prospect", actorKind: "provider" });
    const res = await post(body());
    expect(await res.json()).toEqual({ willText: false, reason: "not_a_prospect" });
    expect(m.send).toHaveBeenCalledTimes(1);
  });

  it("treats a lead past 24 hours as too old without checking the thread", async () => {
    const res = await post(body({ leadCreatedAt: new Date(Date.now() - 25 * 3600_000).toISOString() }));
    expect(await res.json()).toEqual({ willText: false, reason: "too_old" });
    expect(m.plan).not.toHaveBeenCalled();
    expect(m.send.mock.calls[0]![0].data.tooOld).toBe(true);
  });

  it("rejects a bad body", async () => {
    expect((await post(body({ platform: "tiktok" }))).status).toBe(400);
    expect((await post(body({ phoneE164: "not-a-phone" }))).status).toBe(422);
  });
});
