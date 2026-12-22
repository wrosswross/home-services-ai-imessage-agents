import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  ctx: { tenantId: "tenant-A", conversationId: "prov-dm", role: "provider", actorId: "owner" } as Record<string, string>,
  resolve: vi.fn(),
  findDirect: vi.fn(),
  move: vi.fn(),
  bring: vi.fn(),
  providerPhone: vi.fn(),
  existingGroup: vi.fn(),
  actorUpsert: vi.fn(),
}));

vi.mock("@/lib/context", () => ({ requireCtx: () => m.ctx }));
vi.mock("@/lib/prisma", () => ({ prisma: { actor: { upsert: m.actorUpsert } } }));
vi.mock("@/lib/inbox/resolve-relay-customer", () => ({ resolveRelayCustomer: m.resolve }));
vi.mock("@/lib/inbox/provider-active-customer-context", () => ({
  loadProviderActiveCustomerContext: vi.fn(async () => null),
}));
vi.mock("@/lib/inbox/conversation-customer-focus", () => ({
  loadConversationCustomerFocus: vi.fn(async () => null),
}));
vi.mock("@/lib/locale/preferred-language", () => ({ loadProviderPreferredLanguage: vi.fn(async () => "en") }));
vi.mock("@/lib/delivery/direct-customer-thread", () => ({ findDirectThreadForCustomer: m.findDirect }));
vi.mock("@/lib/delivery/move-direct-chat-to-group", () => ({
  moveDirectChatToGroup: m.move,
  bringOwnerIntoGroup: m.bring,
}));
vi.mock("@/lib/delivery/customer-provider-group", () => ({
  resolveProviderPhone: m.providerPhone,
  findExistingCustomerGroup: m.existingGroup,
}));

import { addMeToCustomerChat } from "@/lib/tools/provider/add-me-to-customer-chat";

const run = (customerIdentifier: string) =>
  (addMeToCustomerChat.handler as (i: unknown, o: unknown) => Promise<string>)({ customerIdentifier }, null);

const SARAH = {
  kind: "lookup",
  customer: { actorId: "actor-sarah", firstName: "Sarah", lastName: "Jones", phone: "(404) 555-0123" },
};
const LINE = "Adding Reed from Clearwater Pro Wash so you two can talk directly.";

beforeEach(() => {
  vi.clearAllMocks();
  m.ctx = { tenantId: "tenant-A", conversationId: "prov-dm", role: "provider", actorId: "owner" };
  m.resolve.mockResolvedValue(SARAH);
  m.findDirect.mockResolvedValue(null);
  m.providerPhone.mockResolvedValue({ phoneE164: "+14045559999" });
  m.existingGroup.mockResolvedValue(null);
});

describe("add_me_to_customer_chat", () => {
  it("owner says 'add me to the chat with Sarah' on a direct thread: moves it to a group", async () => {
    m.findDirect.mockResolvedValue({ conversationId: "direct-1", marker: { movedToGroupAt: undefined } });
    m.move.mockResolvedValue({ status: "moved", groupConversationId: "g1", line: LINE, ownerName: "Reed" });

    const result = await run("Sarah");

    expect(m.findDirect).toHaveBeenCalledWith({ tenantId: "tenant-A", customerPhoneE164: "+14045550123" });
    expect(m.move).toHaveBeenCalledWith({ conversationId: "direct-1", trigger: "owner_asked" });
    expect(result).toBe(`OK: Started a group text with you and Sarah Jones. They saw: "${LINE}" Reply in that group to talk with them.`);
  });

  it("says so and sends nothing when they're already in a group together", async () => {
    m.existingGroup.mockResolvedValue({ conversationId: "g1", groupId: "grp", pendingOpener: false });
    const result = await run("Sarah");
    expect(result).toBe("You're already in a group text with Sarah Jones. Reply there to talk with them.");
    expect(m.bring).not.toHaveBeenCalled();
  });

  it("opens a group for a customer with no direct thread", async () => {
    m.bring.mockResolvedValue({ status: "moved", groupConversationId: "g2", line: LINE, ownerName: "Reed" });
    await run("Sarah");
    expect(m.bring).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-A",
        customerActorId: "actor-sarah",
        customerPhoneE164: "+14045550123",
        trigger: "owner_asked",
      }),
    );
  });

  it("reports a group that can't be made and keeps relaying", async () => {
    m.findDirect.mockResolvedValue({ conversationId: "direct-1", marker: {} });
    m.move.mockResolvedValue({ status: "group_unavailable", reason: "group_create_failed", ownerName: "Reed" });
    expect(await run("Sarah")).toContain("Couldn't start a group text with Sarah Jones (group_create_failed), so it stays one-on-one.");
  });

  it("asks which customer when the name is ambiguous, and refuses non-owners", async () => {
    m.resolve.mockResolvedValue({
      kind: "lookup_ambiguous",
      customers: [{ firstName: "Sarah", lastName: "Jones" }, { firstName: "Sarah", lastName: "Lee" }],
    });
    expect(await run("Sarah")).toBe("Found 2 matches, which one?\n1. Sarah Jones\n2. Sarah Lee");

    m.ctx = { ...m.ctx, role: "crew" };
    expect(await run("Sarah")).toContain("Only the owner");
  });
});
