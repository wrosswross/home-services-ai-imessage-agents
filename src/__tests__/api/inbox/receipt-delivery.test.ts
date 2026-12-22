import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireInboxTenant = vi.hoisted(() => vi.fn());
const mockGetLatest = vi.hoisted(() => vi.fn());
const mockGetByTransition = vi.hoisted(() => vi.fn());
const mockResend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/api-handler", () => ({
  requireInboxTenant: mockRequireInboxTenant,
}));

vi.mock("@/lib/inbox/receipt-delivery-queries", () => ({
  getLatestReceiptDelivery: mockGetLatest,
  getReceiptDeliveryByTransition: mockGetByTransition,
}));

vi.mock("@/lib/inbox/receipt-delivery-resend", () => ({
  ReceiptResendInProgressError: class ReceiptResendInProgressError extends Error {
    paymentTransitionId: string;
    constructor(paymentTransitionId: string) {
      super("Receipt resend is already processing");
      this.name = "ReceiptResendInProgressError";
      this.paymentTransitionId = paymentTransitionId;
    }
  },
  pendingReceiptResendView: (opts: {
    invoiceId: string;
    paymentTransitionId: string;
    attempt: unknown;
  }) => ({
    invoiceId: opts.invoiceId,
    paymentTransitionId: opts.paymentTransitionId,
    outcome: "pending",
    duplicateAttempt: true,
    alreadySent: false,
    delivery: {
      sms: { status: "skipped", reason: "receipt delivery is already processing" },
      email: {
        status: "skipped",
        reason: "receipt delivery is already processing",
      },
      smsThread: null,
    },
    attempt: opts.attempt,
  }),
  resendInvoiceReceipt: mockResend,
}));

vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

import { GET } from "@/app/api/inbox/invoices/[id]/receipt/route";
import { POST } from "@/app/api/inbox/invoices/[id]/receipt/resend/route";
import { ReceiptResendInProgressError } from "@/lib/inbox/receipt-delivery-resend";

const TENANT = "22222222-2222-4222-8222-222222222222";
const INVOICE = "11111111-1111-4111-8111-111111111111";

const sentAttempt = {
  id: "33333333-3333-4333-8333-333333333333",
  invoiceId: INVOICE,
  paymentTransitionId: "paid-v1",
  status: "completed",
  outcome: "sent" as const,
  channels: {
    sms: { status: "sent", reason: null },
    email: { status: "skipped", reason: "no email on file" },
  },
  completedAt: "2026-08-31T12:00:00.000Z",
  createdAt: "2026-08-31T11:59:00.000Z",
  updatedAt: "2026-08-31T12:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireInboxTenant.mockReturnValue({ tenantId: TENANT });
});

describe("GET /api/inbox/invoices/[id]/receipt", () => {
  it("rejects unsigned requests before reading deliveries", async () => {
    mockRequireInboxTenant.mockReturnValue({
      error: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const response = await GET(
      new Request(`http://localhost/api/inbox/invoices/${INVOICE}/receipt`),
      { params: Promise.resolve({ id: INVOICE }) },
    );

    expect(response.status).toBe(401);
    expect(mockGetLatest).not.toHaveBeenCalled();
  });

  it("returns pending when no delivery row exists yet", async () => {
    mockGetLatest.mockResolvedValue(null);

    const response = await GET(
      new Request(`http://localhost/api/inbox/invoices/${INVOICE}/receipt`),
      { params: Promise.resolve({ id: INVOICE }) },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      invoiceId: INVOICE,
      found: false,
      outcome: "pending",
      paymentTransitionId: null,
      attempt: null,
    });
    expect(mockGetLatest).toHaveBeenCalledWith(TENANT, INVOICE);
  });

  it("returns a sent attempt for the signed tenant", async () => {
    mockGetLatest.mockResolvedValue(sentAttempt);

    const response = await GET(
      new Request(`http://localhost/api/inbox/invoices/${INVOICE}/receipt`),
      { params: Promise.resolve({ id: INVOICE }) },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe("sent");
    expect(body.found).toBe(true);
    expect(body.attempt).toEqual(sentAttempt);
  });

  it("looks up a specific paymentTransitionId", async () => {
    mockGetByTransition.mockResolvedValue({
      ...sentAttempt,
      outcome: "failed",
      paymentTransitionId: "resend:attempt-1",
      channels: {
        sms: { status: "failed", reason: "text could not be sent" },
        email: { status: "failed", reason: "email provider error" },
      },
    });

    const response = await GET(
      new Request(
        `http://localhost/api/inbox/invoices/${INVOICE}/receipt?paymentTransitionId=${encodeURIComponent("resend:attempt-1")}`,
      ),
      { params: Promise.resolve({ id: INVOICE }) },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe("failed");
    expect(mockGetByTransition).toHaveBeenCalledWith(
      TENANT,
      INVOICE,
      "resend:attempt-1",
    );
  });
});

describe("POST /api/inbox/invoices/[id]/receipt/resend", () => {
  it("rejects unsigned resend requests", async () => {
    mockRequireInboxTenant.mockReturnValue({
      error: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const response = await POST(
      new Request(`http://localhost/api/inbox/invoices/${INVOICE}/receipt/resend`, {
        method: "POST",
        body: JSON.stringify({ attemptId: "click-1" }),
      }),
      { params: Promise.resolve({ id: INVOICE }) },
    );

    expect(response.status).toBe(401);
    expect(mockResend).not.toHaveBeenCalled();
  });

  it("requires attemptId", async () => {
    const response = await POST(
      new Request(`http://localhost/api/inbox/invoices/${INVOICE}/receipt/resend`, {
        method: "POST",
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: INVOICE }) },
    );

    expect(response.status).toBe(400);
    expect(mockResend).not.toHaveBeenCalled();
  });

  it("resends with a unique attempt id", async () => {
    mockResend.mockResolvedValue({
      invoiceId: INVOICE,
      paymentTransitionId: "resend:click-1",
      outcome: "sent",
      duplicateAttempt: false,
      alreadySent: false,
      delivery: {
        sms: { status: "sent" },
        email: { status: "skipped", reason: "no email on file" },
        smsThread: null,
      },
      attempt: {
        ...sentAttempt,
        paymentTransitionId: "resend:click-1",
      },
    });

    const response = await POST(
      new Request(`http://localhost/api/inbox/invoices/${INVOICE}/receipt/resend`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attemptId: "click-1" }),
      }),
      { params: Promise.resolve({ id: INVOICE }) },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe("sent");
    expect(body.duplicateAttempt).toBe(false);
    expect(mockResend).toHaveBeenCalledWith({
      tenantId: TENANT,
      invoiceId: INVOICE,
      attemptId: "click-1",
    });
  });

  it("returns duplicateAttempt when the same attempt is retried", async () => {
    mockResend.mockResolvedValue({
      invoiceId: INVOICE,
      paymentTransitionId: "resend:click-1",
      outcome: "sent",
      duplicateAttempt: true,
      alreadySent: true,
      delivery: {
        sms: { status: "sent" },
        email: { status: "skipped", reason: "no email on file" },
        smsThread: null,
      },
      attempt: {
        ...sentAttempt,
        paymentTransitionId: "resend:click-1",
      },
    });

    const response = await POST(
      new Request(`http://localhost/api/inbox/invoices/${INVOICE}/receipt/resend`, {
        method: "POST",
        body: JSON.stringify({ attemptId: "click-1" }),
      }),
      { params: Promise.resolve({ id: INVOICE }) },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.duplicateAttempt).toBe(true);
    expect(body.alreadySent).toBe(true);
    expect(body.outcome).toBe("sent");
  });

  it("returns pending for an in-flight duplicate attempt", async () => {
    mockResend.mockRejectedValue(
      new ReceiptResendInProgressError("resend:click-2"),
    );
    mockGetByTransition.mockResolvedValue({
      ...sentAttempt,
      status: "processing",
      outcome: "pending",
      paymentTransitionId: "resend:click-2",
      completedAt: null,
      channels: {
        sms: { status: "pending", reason: null },
        email: { status: "pending", reason: null },
      },
    });

    const response = await POST(
      new Request(`http://localhost/api/inbox/invoices/${INVOICE}/receipt/resend`, {
        method: "POST",
        body: JSON.stringify({ attemptId: "click-2" }),
      }),
      { params: Promise.resolve({ id: INVOICE }) },
    );
    const body = await response.json();

    expect(response.status).toBe(409);
    expect(body.outcome).toBe("pending");
    expect(body.duplicateAttempt).toBe(true);
    expect(body.paymentTransitionId).toBe("resend:click-2");
  });

  it("surfaces skipped_by_preference from a completed resend", async () => {
    mockResend.mockResolvedValue({
      invoiceId: INVOICE,
      paymentTransitionId: "resend:pref-1",
      outcome: "skipped_by_preference",
      duplicateAttempt: false,
      alreadySent: false,
      delivery: {
        sms: { status: "skipped", reason: "payment receipts disabled" },
        email: { status: "skipped", reason: "payment receipts disabled" },
        smsThread: null,
      },
      attempt: null,
    });

    const response = await POST(
      new Request(`http://localhost/api/inbox/invoices/${INVOICE}/receipt/resend`, {
        method: "POST",
        body: JSON.stringify({ attemptId: "pref-1" }),
      }),
      { params: Promise.resolve({ id: INVOICE }) },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.outcome).toBe("skipped_by_preference");
  });
});
