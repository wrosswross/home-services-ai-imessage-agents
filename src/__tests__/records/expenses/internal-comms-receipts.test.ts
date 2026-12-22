import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  buildInternalSignatureHeaders,
  INTERNAL_TENANT_HEADER,
} from "@/records/lib/comms/internal-signature";

const mockUploadReceipt = vi.hoisted(() => vi.fn());

vi.mock("@/records/lib/expenses/receipt-storage", () => ({
  uploadReceipt: (...args: unknown[]) => mockUploadReceipt(...args),
}));

import { POST } from "@/app/api/internal/comms/receipts/route";

const SECRET = "0123456789abcdef0123456789abcdef";
const TENANT = "11111111-1111-4111-8111-111111111111";
const EXPENSE = "22222222-2222-4222-8222-222222222222";

function signedRequest(body: unknown, tenantId = TENANT): NextRequest {
  const headers = buildInternalSignatureHeaders(SECRET, tenantId);
  return new NextRequest("http://localhost/api/internal/comms/receipts", {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/internal/comms/receipts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("COMMS_INTERNAL_SECRET", SECRET);
    mockUploadReceipt.mockResolvedValue(`${TENANT}/${EXPENSE}/receipt.jpg`);
  });

  it("uploads via Village storage and returns the path", async () => {
    const res = await POST(
      signedRequest({
        expenseId: EXPENSE,
        fileName: "receipt.jpg",
        mimeType: "image/jpeg",
        base64: Buffer.from("hello").toString("base64"),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { path: string; fileName: string };
    expect(json.path).toBe(`${TENANT}/${EXPENSE}/receipt.jpg`);
    expect(mockUploadReceipt).toHaveBeenCalledWith({
      providerProfileId: TENANT,
      expenseId: EXPENSE,
      fileName: "receipt.jpg",
      mimeType: "image/jpeg",
      base64: expect.any(String),
    });
  });

  it("rejects unsigned requests", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/internal/comms/receipts", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [INTERNAL_TENANT_HEADER]: TENANT,
        },
        body: JSON.stringify({
          expenseId: EXPENSE,
          fileName: "receipt.jpg",
          mimeType: "image/jpeg",
          base64: "aGVsbG8=",
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(mockUploadReceipt).not.toHaveBeenCalled();
  });
});
