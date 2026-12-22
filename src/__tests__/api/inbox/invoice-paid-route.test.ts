import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock("@/inngest/client", () => ({ inngest: { send: m.send } }));
vi.mock("@/lib/inbox/api-handler", () => ({
  requireInboxTenant: () => ({ tenantId: "22222222-2222-4222-8222-222222222222" }),
}));

import { POST } from "@/app/api/inbox/invoice-paid/route";

const INVOICE = "11111111-1111-4111-8111-111111111111";
const OFF_URL = "https://village.example.com/autopay-off/a.b";

function post(body: unknown) {
  return POST(new Request("http://x", { method: "POST", body: JSON.stringify(body) }));
}

// One text per visit: an automatic charge's receipt names the card.
describe("POST /api/inbox/invoice-paid", () => {
  beforeEach(() => {
    m.send.mockReset();
    m.send.mockResolvedValue(undefined);
  });

  it("passes the charged card's last 4 with the turn-off link to the receipt", async () => {
    const res = await post({ invoiceId: INVOICE, autopayOffUrl: OFF_URL, autopayCardLast4: "4242" });
    expect(res.status).toBe(202);
    expect(m.send.mock.calls[0]![0].data).toMatchObject({
      autopayOffUrl: OFF_URL,
      autopayCardLast4: "4242",
    });
  });

  it("drops a card with no turn-off link (not an automatic charge)", async () => {
    await post({ invoiceId: INVOICE, autopayCardLast4: "4242" });
    expect(m.send.mock.calls[0]![0].data).not.toHaveProperty("autopayCardLast4");
  });

  it("passes what the card was charged with the turn-off link, and only then", async () => {
    await post({ invoiceId: INVOICE, autopayOffUrl: OFF_URL, autopayChargedCents: 15000 });
    expect(m.send.mock.calls[0]![0].data).toMatchObject({ autopayChargedCents: 15000 });
    await post({ invoiceId: INVOICE, autopayChargedCents: 15000 });
    expect(m.send.mock.calls[1]![0].data).not.toHaveProperty("autopayChargedCents");
  });

  it("rejects a charged amount that isn't whole positive cents", async () => {
    for (const autopayChargedCents of [0, -100, 150.5, "15000"]) {
      const res = await post({ invoiceId: INVOICE, autopayOffUrl: OFF_URL, autopayChargedCents });
      expect(res.status, String(autopayChargedCents)).toBe(400);
    }
  });

  it("rejects anything but 4 digits", async () => {
    for (const autopayCardLast4 of ["42", "42424", "abcd", "4242 "]) {
      const res = await post({ invoiceId: INVOICE, autopayOffUrl: OFF_URL, autopayCardLast4 });
      expect(res.status, autopayCardLast4).toBe(400);
    }
  });
});
