import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDeliver = vi.hoisted(() => vi.fn());
const mockEnv = vi.hoisted(() => ({
  NODE_ENV: "production" as "production" | "test",
  COMMS_INTERNAL_SECRET: "0123456789abcdef0123456789abcdef",
}));

vi.mock("@/lib/present/deliver-approval-receipt", () => ({
  deliverApprovalReceipt: mockDeliver,
}));

vi.mock("@/lib/env", () => ({ env: mockEnv }));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { buildInternalSignatureHeaders } from "@/lib/inbox/internal-signature";
import {
  approvalReceiptIdempotencyKey,
  handleApprovalReceiptRequest,
} from "@/lib/inbox/handle-approval-receipt";

const TENANT = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";

function signedPost(body: unknown, tenantId = TENANT) {
  const headers = buildInternalSignatureHeaders(
    mockEnv.COMMS_INTERNAL_SECRET,
    tenantId,
  );
  return new Request("http://localhost/api/inbox/approval-receipt", {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockEnv.NODE_ENV = "production";
  mockDeliver.mockResolvedValue({
    queued: true,
    channel: "phone",
    maskedDestination: "+1••••••0100",
  });
});

describe("POST /api/inbox/approval-receipt", () => {
  it("rejects unsigned and badly signed production requests", async () => {
    const unsigned = await handleApprovalReceiptRequest(
      new Request("http://localhost/api/inbox/approval-receipt", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-village-tenant-id": TENANT,
        },
        body: JSON.stringify({
          sessionId: SESSION,
          idempotencyKey: "k1",
        }),
      }),
    );
    expect(unsigned.status).toBe(401);
    expect(mockDeliver).not.toHaveBeenCalled();

    const bad = await handleApprovalReceiptRequest(
      new Request("http://localhost/api/inbox/approval-receipt", {
        method: "POST",
        headers: {
          ...buildInternalSignatureHeaders(mockEnv.COMMS_INTERNAL_SECRET, TENANT),
          "x-village-internal-signature": "00".repeat(32),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sessionId: SESSION,
          idempotencyKey: "k1",
        }),
      }),
    );
    expect(bad.status).toBe(401);
    expect(mockDeliver).not.toHaveBeenCalled();
  });

  it("accepts a valid Village HMAC and forwards sessionId plus idempotencyKey", async () => {
    const res = await handleApprovalReceiptRequest(
      signedPost({
        sessionId: SESSION,
        idempotencyKey: `present:${SESSION}:approval-receipt`,
      }),
    );

    expect(res.status).toBe(200);
    expect(mockDeliver).toHaveBeenCalledWith({
      tenantId: TENANT,
      sessionId: SESSION,
      idempotencyKey: `present:${SESSION}:approval-receipt`,
      plan: null,
    });
    await expect(res.json()).resolves.toEqual({
      queued: true,
      channel: "phone",
      maskedDestination: "+1••••••0100",
    });
  });

  it("returns 400 for a body that is not {sessionId, idempotencyKey}", async () => {
    const res = await handleApprovalReceiptRequest(
      signedPost({ sessionId: "not-a-uuid", phone: "+14045550100" }),
    );
    expect(res.status).toBe(400);
    expect(mockDeliver).not.toHaveBeenCalled();
  });

  it("rejects an idempotency key that is not derived from the session", async () => {
    const res = await handleApprovalReceiptRequest(
      signedPost({
        sessionId: SESSION,
        idempotencyKey: "caller-controlled-key",
      }),
    );

    expect(res.status).toBe(400);
    expect(mockDeliver).not.toHaveBeenCalled();
  });

  it("fails closed with 409 before approval", async () => {
    mockDeliver.mockResolvedValueOnce({
      queued: false,
      channel: null,
      maskedDestination: null,
      reason: "not_accepted",
    });

    const res = await handleApprovalReceiptRequest(
      signedPost({
        sessionId: SESSION,
        idempotencyKey: approvalReceiptIdempotencyKey(SESSION),
      }),
    );
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      queued: false,
      channel: null,
      maskedDestination: null,
      reason: "not_accepted",
    });
  });
});
