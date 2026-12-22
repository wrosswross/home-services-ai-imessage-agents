import { describe, it, expect, vi, beforeEach } from "vitest";

// server-only is a build-time guard; inert under vitest.
vi.mock("server-only", () => ({}));

const mockGetClaims = vi.hoisted(() => vi.fn());

vi.mock("@/records/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getClaims: mockGetClaims },
  })),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { findUnique: vi.fn() },
  },
}));

import { prisma } from "@/records/lib/prisma";
import { proxyToCommsStream } from "@/records/lib/comms/server";
import type { NextRequest } from "next/server";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function makeRequest(): NextRequest {
  return new Request("http://localhost/api/inbox/assistant/sessions/abc/messages", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "hello" }),
  }) as unknown as NextRequest;
}

function sseBody(...events: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${event}\n\n`));
      }
      controller.close();
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.stubEnv("COMMS_INTERNAL_SECRET", "0123456789abcdef0123456789abcdef");
  vi.stubEnv("COMMS_API_URL", "https://comms.example");
});

describe("proxyToCommsStream", () => {
  it("signs the request and pipes the SSE body through unbuffered", async () => {
    mockGetClaims.mockResolvedValue({
      data: { claims: { sub: "user-1", app_metadata: { provider_profile_id: TENANT_ID } } },
      error: null,
    });
    vi.mocked(prisma.providerProfile.findUnique).mockResolvedValue({
      id: TENANT_ID,
    } as never);

    const fetchMock = vi.fn(
      async () =>
        new Response(sseBody('{"type":"start"}', "[DONE]"), {
          status: 200,
          headers: {
            "content-type": "text/event-stream",
            "x-vercel-ai-ui-message-stream": "v1",
          },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await proxyToCommsStream(makeRequest(), "/api/assistant/sessions/abc/messages");

    expect(res.status).toBe(200);
    expect(res.headers.get("x-vercel-ai-ui-message-stream")).toBe("v1");
    const text = await res.text();
    expect(text).toContain('{"type":"start"}');
    expect(text).toContain("[DONE]");

    const [url, init] = fetchMock.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://comms.example/api/assistant/sessions/abc/messages");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-village-tenant-id"]).toBe(TENANT_ID);
    expect(headers["x-village-internal-signature"]).toBeDefined();
  });

  it("returns 401 when the provider session is not authenticated", async () => {
    mockGetClaims.mockResolvedValue({ data: { claims: null }, error: null });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const res = await proxyToCommsStream(makeRequest(), "/api/assistant/sessions");

    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
