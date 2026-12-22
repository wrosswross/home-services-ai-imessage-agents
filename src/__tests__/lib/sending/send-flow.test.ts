// The send flow: a send request sends after a 60-second hold the owner can
// cancel; exceptions ask first; missing contacts never stall.
import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  doc: null as unknown,
  exceptions: [] as unknown[],
  planAllowed: true,
  clearPending: vi.fn(),
}));

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/gateway/deps", () => ({ gatewayDeps: {} }));
vi.mock("@/lib/sending/sendable-document", () => ({ loadSendableDocument: vi.fn(async () => mocks.doc) }));
vi.mock("@/lib/sending/send-exceptions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sending/send-exceptions")>()),
  checkSendExceptions: vi.fn(async () => mocks.exceptions),
}));
vi.mock("@/lib/inbox/document-plan-limit", async () => {
  class DocumentLimitReachedError extends Error {}
  return {
    DocumentLimitReachedError,
    assertDocumentWithinPlan: vi.fn(async () => {
      if (!mocks.planAllowed) throw new DocumentLimitReachedError("limit");
    }),
    documentLimitToolResult: () => "FAILED: plan limit",
  };
});
vi.mock("@/lib/inbox/pending-document-send", () => ({ clearPendingDocumentSend: mocks.clearPending }));

import { memoryStore } from "@/__tests__/helpers/gateway-memory";
import { deliverDeferredSend, type GatewayDeps } from "@/lib/gateway/send-to-customer";
import type { TransportInput } from "@/lib/gateway/transport";
import { isCancelIntent, tryCancelHeldSends } from "@/lib/sending/cancel-held-send";
import { describeQueuedSend, queueDocumentSend, SEND_HOLD_SECONDS } from "@/lib/sending/queue-document-send";

const TENANT = "11111111-1111-4111-8111-111111111111";
const DOC_ID = "33333333-3333-4333-8333-333333333333";

function susanInvoice(overrides: Record<string, unknown> = {}) {
  return {
    kind: "invoice",
    id: DOC_ID,
    token: "tok-sandra",
    status: "draft",
    number: "VLG-0040",
    totalCents: 8500,
    customerName: "Sandra Turley",
    customerPhone: "+15555550111",
    customerEmail: null,
    customerId: null,
    bookingId: null,
    createdAt: new Date(),
    ...overrides,
  };
}

function harness() {
  let now = new Date("2026-11-23T17:00:00.000Z");
  const store = memoryStore();
  const delivered: TransportInput[] = [];
  const scheduled: Array<{ id: string; at: Date }> = [];
  const deps: GatewayDeps = {
    store,
    // Owner-requested sends never reach the settings check.
    resolveSettings: async () => ({ outcome: "block", reason: "message_off" }),
    checkRecipient: async () => ({ ok: true }),
    quietWindow: async () => ({ start: "21:00", end: "08:00", timezone: "America/New_York" }),
    scheduleDelivery: async (id, at) => {
      scheduled.push({ id, at });
    },
    transport: async (_channel, input) => {
      delivered.push(input);
      return { status: "sent", messageId: randomUUID(), externalId: null };
    },
    alertHeld: async () => undefined,
    now: () => now,
  };
  return {
    deps,
    store,
    delivered,
    scheduled,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
  };
}

const ownerCtx = {
  tenantId: TENANT,
  conversationId: "owner-thread",
  mode: "provider_dm",
  role: "provider",
  actorId: "owner",
  participants: [],
} as never;

beforeEach(() => {
  mocks.doc = susanInvoice();
  mocks.exceptions = [];
  mocks.planAllowed = true;
  mocks.clearPending.mockReset().mockResolvedValue(undefined);
});

describe("corrections: a withdrawn or voided document is never queued", () => {
  it.each(["withdrawn", "cancelled"])("%s: not_sendable, nothing held", async (status) => {
    mocks.doc = susanInvoice({ status });
    const h = harness();
    const result = await queueDocumentSend(
      { tenantId: TENANT, conversationId: "owner-thread", kind: "invoice", document: { token: "tok-sandra" } },
      h.deps,
    );
    expect(result.status).toBe("not_sendable");
    expect(h.store.rows).toHaveLength(0);
  });
});

// A plan visit being charged to the saved card went out as a
// payable invoice. Vinny says so at once instead of holding a send that fails.
describe("an invoice Village is charging to the card on file is never queued", () => {
  it.each([false, true])("resend %s: autopay_pending, nothing held", async (resend) => {
    mocks.doc = susanInvoice({ autopayPending: true });
    const h = harness();
    const result = await queueDocumentSend(
      { tenantId: TENANT, conversationId: "owner-thread", kind: "invoice", document: { token: "tok-sandra" }, resend },
      h.deps,
    );
    expect(result.status).toBe("autopay_pending");
    expect(h.store.rows).toHaveLength(0);
    const text = describeQueuedSend(result);
    expect(text).toMatch(/^OK: nothing sent\./);
    expect(text).toContain("card on file");
    expect(text).not.toContain("\u2014");
  });
});

describe("a send request sends after the hold, with no question", () => {
  it("queues the invoice owner-requested with a 60-second hold, then the document transport delivers it", async () => {
    const h = harness();
    const result = await queueDocumentSend(
      { tenantId: TENANT, conversationId: "owner-thread", kind: "invoice", document: { token: "tok-sandra" } },
      h.deps,
    );
    expect(result.status).toBe("queued");
    expect(h.delivered).toHaveLength(0);
    const row = h.store.rows[0]!;
    expect(row.kind).toBe("invoice");
    expect(row.automated).toBe(false);
    expect(row.heldUntil!.getTime() - Date.now()).toBeLessThanOrEqual(SEND_HOLD_SECONDS * 1000 + 60_000);
    expect(h.scheduled).toHaveLength(1);

    h.advance(SEND_HOLD_SECONDS * 1000 + 1000);
    await deliverDeferredSend(row.id, h.deps);
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0]!.document).toEqual({ type: "invoice", id: DOC_ID });

    const text = describeQueuedSend(result);
    expect(text).toMatch(/^OK: /);
    expect(text).toContain('"cancel" stops it');
    expect(text.split("\n")[0]).not.toMatch(/delivered/i);
  });

  it("a second send request for the same invoice is a no-op", async () => {
    const h = harness();
    const input = { tenantId: TENANT, conversationId: "owner-thread", kind: "invoice" as const, document: { token: "tok-sandra" } };
    await queueDocumentSend(input, h.deps);
    expect((await queueDocumentSend(input, h.deps)).status).toBe("already_queued");
  });
});

describe("cancel within the hold", () => {
  it("nothing is delivered and the invoice stays a draft", async () => {
    const h = harness();
    await queueDocumentSend(
      { tenantId: TENANT, conversationId: "owner-thread", kind: "invoice", document: { token: "tok-sandra" } },
      h.deps,
    );
    h.advance(20_000);
    const reply = await tryCancelHeldSends(ownerCtx, "cancel", h.deps);
    expect(reply?.text).toBe("Stopped. Nothing went to Sandra Turley. The invoice is still a draft.");

    h.advance(60_000);
    await deliverDeferredSend(h.store.rows[0]!.id, h.deps);
    expect(h.delivered).toHaveLength(0);
    expect(h.store.rows[0]!.status).toBe("cancelled");
  });

  it("only short cancel messages count; a bare STOP is the carrier opt-out and never gets here", () => {
    expect(isCancelIntent("cancel")).toBe(true);
    expect(isCancelIntent("wait don't send it")).toBe(true);
    expect(isCancelIntent("stop it")).toBe(true);
    expect(isCancelIntent("stop")).toBe(false);
    expect(isCancelIntent("wait, also add the gutter cleaning to Sandra's invoice please")).toBe(false);
    // These carry another instruction and go to the agent.
    expect(isCancelIntent("Cancel Georgia's Friday job")).toBe(false);
    expect(isCancelIntent("hold on make it $95")).toBe(false);
    expect(isCancelIntent("wait, also add the gutters")).toBe(false);
    expect(isCancelIntent("no")).toBe(false);
    expect(isCancelIntent("no, cancel that")).toBe(true);
  });

  it("a cancel that lands after delivery took the row stops nothing and says nothing", async () => {
    const h = harness();
    await queueDocumentSend(
      { tenantId: TENANT, conversationId: "owner-thread", kind: "invoice", document: { token: "tok-sandra" } },
      h.deps,
    );
    const row = h.store.rows[0]!;
    h.advance(SEND_HOLD_SECONDS * 1000 - 500);
    // Not delivered before the hold is up, even when woken a little early.
    expect((await deliverDeferredSend(row.id, h.deps)).status).toBe("deferred");
    expect(h.delivered).toHaveLength(0);
    h.advance(1000);
    expect(await h.store.claimForDelivery(row.id)).toBe(true);
    expect(await tryCancelHeldSends(ownerCtx, "cancel", h.deps)).toBeNull();
  });

  it("with nothing on hold, 'cancel' goes to the agent as usual", async () => {
    const h = harness();
    expect(await tryCancelHeldSends(ownerCtx, "cancel", h.deps)).toBeNull();
  });
});

describe("ask first only when something looks wrong", () => {
  it("an exception asks one question; confirmed: true sends", async () => {
    mocks.exceptions = [{ code: "first_invoice" }];
    const h = harness();
    const input = { tenantId: TENANT, conversationId: "owner-thread", kind: "invoice" as const, document: { token: "tok-sandra" } };
    const asked = await queueDocumentSend(input, h.deps);
    expect(asked.status).toBe("ask_first");
    expect(describeQueuedSend(asked)).toMatch(/^ASK FIRST: nothing was sent/);
    expect(h.store.rows).toHaveLength(0);
    expect((await queueDocumentSend({ ...input, confirmed: true }, h.deps)).status).toBe("queued");
  });
});

describe("missing contact never stalls", () => {
  it("returns the owner's preview link and asks for the number in the same message", async () => {
    mocks.doc = susanInvoice({ customerPhone: null, customerEmail: null, customerName: "Alan Garcia" });
    const h = harness();
    const result = await queueDocumentSend(
      { tenantId: TENANT, conversationId: "owner-thread", kind: "invoice", document: { token: "tok-sandra" } },
      h.deps,
    );
    expect(result.status).toBe("no_contact");
    const text = describeQueuedSend(result);
    // Forwarded links are the customer's link, so the open counts as sent.
    expect(text).toMatch(/tok-sandra(\s|$)/);
    expect(text).not.toContain("?preview=1");
    expect(text).toContain("forward this link yourself");
    expect(h.store.rows).toHaveLength(0);
  });
});

describe("plan limit", () => {
  it("says so right away instead of after the hold", async () => {
    mocks.planAllowed = false;
    const h = harness();
    const result = await queueDocumentSend(
      { tenantId: TENANT, conversationId: "owner-thread", kind: "invoice", document: { token: "tok-sandra" } },
      h.deps,
    );
    expect(result.status).toBe("plan_limit");
    expect(h.store.rows).toHaveLength(0);
  });
});
