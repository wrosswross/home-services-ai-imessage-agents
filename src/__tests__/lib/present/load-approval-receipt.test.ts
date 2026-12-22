import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: mockQueryRaw },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { loadApprovalReceipt } from "@/lib/present/load-approval-receipt";

const TENANT = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const APPROVAL = "33333333-3333-4333-8333-333333333333";
const QUOTE = "44444444-4444-4444-8444-444444444444";

function row(overrides: Record<string, unknown> = {}) {
  return {
    session_id: SESSION,
    provider_profile_id: TENANT,
    customer_id: "55555555-5555-4555-8555-555555555555",
    session_quote_id: QUOTE,
    version_id: "66666666-6666-4666-8666-666666666666",
    token: "shareTok",
    session_status: "accepted",
    option_index: 0,
    one_time_cents: 12000,
    recurring_cents: 3000,
    approval_id: APPROVAL,
    approval_quote_id: QUOTE,
    snapshot: {
      options: [{ customerName: "Weekly mow", comparisonLabel: "Good" }],
    },
    business_name: "Yard Co",
    owner_first_name: "Vinny",
    owner_last_name: "Hollis",
    customer_phone: "+14045550100",
    customer_email: "pat@example.com",
    customer_tenant_id: TENANT,
    quote_id: QUOTE,
    quote_status: "draft",
    quote_phone: "+14045550100",
    quote_email: "pat@example.com",
    quote_tenant_id: TENANT,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("loadApprovalReceipt", () => {
  it("binds sessionId and tenantId and returns validated receipt facts", async () => {
    mockQueryRaw.mockResolvedValueOnce([row()]);

    const loaded = await loadApprovalReceipt({
      tenantId: TENANT,
      sessionId: SESSION,
    });

    expect(loaded).toMatchObject({
      ok: true,
      data: {
        optionName: "Weekly mow",
        oneTimeCents: 12000,
        recurringCents: 3000,
        token: "shareTok",
        providerName: "Yard Co",
        quoteId: QUOTE,
        destination: { channel: "phone", value: "+14045550100" },
      },
    });
    if (loaded.ok) {
      expect(loaded.data.approvalReference).toBe("33333333".toUpperCase());
    }

    const sql = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.values).toContain(SESSION);
    expect(sql.values).toContain(TENANT);
    expect(sql.strings.join(" ")).toContain("provider_profile_id");
    expect(sql.strings.join(" ")).not.toContain("ip_address");
    expect(sql.strings.join(" ")).not.toContain("user_agent");
  });

  it("fails closed before approval or when state is mismatched", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "session_not_found" });

    mockQueryRaw.mockResolvedValueOnce([row({ session_status: "selected" })]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "not_accepted" });

    mockQueryRaw.mockResolvedValueOnce([row({ approval_id: null })]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "missing_approval" });

    mockQueryRaw.mockResolvedValueOnce([
      row({ option_index: null, one_time_cents: null }),
    ]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "missing_selection" });

    mockQueryRaw.mockResolvedValueOnce([row({ snapshot: null, version_id: null })]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "missing_version" });

    mockQueryRaw.mockResolvedValueOnce([row({ option_index: 4 })]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "invalid_option" });

    mockQueryRaw.mockResolvedValueOnce([
      row({
        quote_id: null,
        session_quote_id: null,
        approval_quote_id: null,
      }),
    ]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "missing_draft_quote" });

    mockQueryRaw.mockResolvedValueOnce([row({ quote_status: "sent" })]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "quote_not_draft" });

    mockQueryRaw.mockResolvedValueOnce([
      row({ customer_tenant_id: "99999999-9999-4999-8999-999999999999" }),
    ]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "tenant_mismatch" });

    mockQueryRaw.mockResolvedValueOnce([
      row({
        customer_phone: null,
        quote_phone: null,
        customer_email: null,
        quote_email: null,
      }),
    ]);
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "missing_destination" });
  });

  it("falls back to email when the customer has no phone", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      row({ customer_phone: null, quote_phone: null }),
    ]);
    const loaded = await loadApprovalReceipt({
      tenantId: TENANT,
      sessionId: SESSION,
    });
    expect(loaded).toMatchObject({
      ok: true,
      data: { destination: { channel: "email", value: "pat@example.com" } },
    });
  });

  it("fails closed when the presentation tables are not readable yet", async () => {
    mockQueryRaw.mockRejectedValueOnce(new Error("relation does not exist"));
    expect(
      await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION }),
    ).toEqual({ ok: false, reason: "incomplete_state" });
  });
});

describe("loadApprovalReceipt for a plan sign-up", () => {
  it("needs no draft quote when the approval made a plan", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      row({
        quote_id: null,
        session_quote_id: null,
        approval_quote_id: null,
        quote_status: null,
        quote_tenant_id: null,
        approval_agreement_id: "77777777-7777-4777-8777-777777777777",
      }),
    ]);
    const loaded = await loadApprovalReceipt({ tenantId: TENANT, sessionId: SESSION });
    expect(loaded).toMatchObject({
      ok: true,
      data: { quoteId: null, agreementId: "77777777-7777-4777-8777-777777777777" },
    });
  });
});
