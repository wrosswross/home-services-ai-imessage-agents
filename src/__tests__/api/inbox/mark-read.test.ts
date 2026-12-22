import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/inbox/ensure-provider-participant", () => ({
  ensureProviderParticipantForRead: vi.fn(),
}));

vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: vi.fn(),
}));

vi.mock("@/lib/channels/blooio/client", () => ({
  blooioMarkAsRead: vi.fn().mockResolvedValue(undefined),
  blooioChatIdFromStoredSid: vi.fn(
    (sid: string | null, phone?: string | null) =>
      sid?.startsWith("group:") ? sid.slice("group:".length) : phone ?? null,
  ),
}));

vi.mock("@/lib/env", () => ({
  env: {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://user:pass@host:5432/db",
    DIRECT_URL: "postgresql://user:pass@host:5432/db",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test",
    INNGEST_EVENT_KEY: "test-key",
    INNGEST_SIGNING_KEY: "test-signing",
    APP_URL: "http://localhost:3000",
  },
}));

import { blooioMarkAsRead } from "@/lib/channels/blooio/client";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { ensureProviderParticipantForRead } from "@/lib/inbox/ensure-provider-participant";
import { prisma } from "@/lib/prisma";
import { POST } from "@/app/api/inbox/threads/[id]/mark-read/route";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const THREAD_ID = "22222222-2222-4222-8222-222222222222";

function authedRequest() {
  return new Request(`http://localhost/api/inbox/threads/${THREAD_ID}/mark-read`, {
    method: "POST",
    headers: { "X-Village-Tenant-Id": TENANT_ID },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getSmsSenderAddress).mockResolvedValue("+14041000005");
  vi.mocked(ensureProviderParticipantForRead).mockResolvedValue({
    lastReadAt: new Date("2026-08-16T12:00:00.000Z"),
    created: false,
    repaired: false,
  });
});

describe("POST /api/inbox/threads/[id]/mark-read", () => {
  it("repairs the provider participant and tells Blooio the chat was read", async () => {
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue({
      id: THREAD_ID,
      blooioSid: "group:grp_cust",
      participants: [
        {
          role: "homeowner",
          phoneE164: "+14045550101",
          actor: { phoneE164: "+14045550101" },
        },
      ],
    } as never);

    const res = await POST(authedRequest(), { params: Promise.resolve({ id: THREAD_ID }) });
    expect(res).toBeDefined();
    const body = await res!.json();

    expect(res!.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(typeof body.lastReadAt).toBe("string");
    expect(vi.mocked(ensureProviderParticipantForRead)).toHaveBeenCalledWith({
      conversationId: THREAD_ID,
      tenantId: TENANT_ID,
      lastReadAt: expect.any(Date),
    });
    expect(vi.mocked(blooioMarkAsRead)).toHaveBeenCalledWith({
      fromPhoneE164: "+14041000005",
      chatId: "grp_cust",
    });
  });

  it("returns 404 when the thread is missing", async () => {
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue(null);

    const res = await POST(authedRequest(), { params: Promise.resolve({ id: THREAD_ID }) });
    expect(res).toBeDefined();

    expect(res!.status).toBe(404);
    expect(vi.mocked(ensureProviderParticipantForRead)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioMarkAsRead)).not.toHaveBeenCalled();
  });
});
