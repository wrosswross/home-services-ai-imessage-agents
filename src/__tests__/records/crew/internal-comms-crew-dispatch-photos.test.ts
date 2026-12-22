import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  buildInternalSignatureHeaders,
  INTERNAL_TENANT_HEADER,
} from "@/records/lib/comms/internal-signature";

const mockUpload = vi.hoisted(() => vi.fn());

vi.mock("@/records/lib/crew/dispatch-photos", () => ({
  uploadCrewDispatchPhotoFromBase64: (...args: unknown[]) => mockUpload(...args),
}));

import { POST } from "@/app/api/internal/comms/crew-dispatch-photos/route";

const SECRET = "0123456789abcdef0123456789abcdef";
const TENANT = "11111111-1111-4111-8111-111111111111";
const DISPATCH = "22222222-2222-4222-8222-222222222222";

function signedRequest(body: unknown, tenantId = TENANT): NextRequest {
  const headers = buildInternalSignatureHeaders(SECRET, tenantId);
  return new NextRequest("http://localhost/api/internal/comms/crew-dispatch-photos", {
    method: "POST",
    headers: {
      ...headers,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/internal/comms/crew-dispatch-photos", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("COMMS_INTERNAL_SECRET", SECRET);
    mockUpload.mockResolvedValue({
      ok: true,
      photo: {
        id: "33333333-3333-4333-8333-333333333333",
        fileUrl: "https://signed.example/photo.jpg",
        fileName: "job.jpg",
        fileSizeBytes: 12,
        mimeType: "image/jpeg",
        caption: null,
        sortOrder: 0,
      },
    });
  });

  it("uploads via Village storage and returns the photo id", async () => {
    const res = await POST(
      signedRequest({
        dispatchId: DISPATCH,
        fileName: "job.jpg",
        mimeType: "image/jpeg",
        base64: Buffer.from("hello").toString("base64"),
      }),
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as { id: string; fileUrl: string };
    expect(json.id).toBe("33333333-3333-4333-8333-333333333333");
    expect(mockUpload).toHaveBeenCalledWith({
      dispatchId: DISPATCH,
      providerProfileId: TENANT,
      fileName: "job.jpg",
      mimeType: "image/jpeg",
      base64: expect.any(String),
      caption: null,
    });
  });

  it("rejects unsigned requests", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/internal/comms/crew-dispatch-photos", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [INTERNAL_TENANT_HEADER]: TENANT,
        },
        body: JSON.stringify({
          dispatchId: DISPATCH,
          fileName: "job.jpg",
          mimeType: "image/jpeg",
          base64: "aGVsbG8=",
        }),
      }),
    );
    expect(res.status).toBe(401);
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it("maps upload failures to the status from the shared helper", async () => {
    mockUpload.mockResolvedValueOnce({
      ok: false,
      status: 404,
      error: "Dispatch not found",
    });
    const res = await POST(
      signedRequest({
        dispatchId: DISPATCH,
        fileName: "job.jpg",
        mimeType: "image/jpeg",
        base64: Buffer.from("hello").toString("base64"),
      }),
    );
    expect(res.status).toBe(404);
  });
});
