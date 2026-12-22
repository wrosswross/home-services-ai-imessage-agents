// Customer texts reach Village's lead record through the
// signed leads/text route, in order, with one key per message.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ recordLeadText: vi.fn(), actorFind: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ prisma: { actor: { findUnique: mocks.actorFind } } }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/village/leads-client", () => ({ recordLeadText: mocks.recordLeadText }));
vi.mock("@/lib/inngest", () => ({ inngest: { createFunction: vi.fn(() => ({})) } }));

import { recordLeadActivity } from "@/inngest/functions/record-lead-activity";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.actorFind.mockResolvedValue({ phoneE164: "+14045550101", firstName: "Chris", lastName: "Patel", kind: "homeowner" });
  mocks.recordLeadText.mockResolvedValue({ ok: true, result: { action: "recorded", leadId: "lead-1" } });
});

const items = [
  { direction: "inbound" as const, text: "Roof wash?", at: "2026-11-27T15:00:00.000Z", key: "in:sid-1" },
  { direction: "outbound" as const, by: "vinny" as const, text: "Sure", at: "2026-11-27T15:00:01.000Z", key: "reply:out-1" },
];

describe("recordLeadActivity", () => {
  it("sends each text with the customer's phone and name, in order", async () => {
    await recordLeadActivity({ tenantId: "t-1", customerActorId: "a-1", items });
    expect(mocks.recordLeadText.mock.calls).toEqual([
      [
        "t-1",
        { phone: "+14045550101", direction: "inbound", name: "Chris Patel", text: "Roof wash?", at: items[0]!.at },
        "lead-activity:in:sid-1",
      ],
      [
        "t-1",
        { phone: "+14045550101", direction: "outbound", by: "vinny", name: "Chris Patel", text: "Sure", at: items[1]!.at },
        "lead-activity:reply:out-1",
      ],
    ]);
  });

  it("credits an untagged outbound text to the owner", async () => {
    await recordLeadActivity({
      tenantId: "t-1",
      phoneE164: "+14045550101",
      items: [{ direction: "outbound", text: "Your quote", at: items[0]!.at, key: "dispatch:q" }],
    });
    expect(mocks.recordLeadText.mock.calls[0]![1]).toMatchObject({ direction: "outbound", by: "owner" });
  });

  it("never records an owner or crew member as a lead", async () => {
    mocks.actorFind.mockResolvedValue({ phoneE164: "+1404", firstName: null, lastName: null, kind: "provider" });
    expect(await recordLeadActivity({ tenantId: "t-1", customerActorId: "a-1", items })).toEqual([
      { skipped: "not_a_customer" },
    ]);
    expect(mocks.recordLeadText).not.toHaveBeenCalled();
  });

  it("retries when Village is down and gives up on a 4xx", async () => {
    mocks.recordLeadText.mockResolvedValueOnce({ ok: false, status: 502, code: "unreachable" });
    await expect(recordLeadActivity({ tenantId: "t-1", customerActorId: "a-1", items })).rejects.toThrow();
    mocks.recordLeadText.mockResolvedValue({ ok: false, status: 400, code: "invalid" });
    expect(await recordLeadActivity({ tenantId: "t-1", phoneE164: "+14045550101", items: [items[0]!] })).toEqual([
      { skipped: "invalid" },
    ]);
  });
});
