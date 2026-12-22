import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://user:pass@host:5432/db",
    DIRECT_URL: "postgresql://user:pass@host:5432/db",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
    INNGEST_EVENT_KEY: "test-key",
    INNGEST_SIGNING_KEY: "test-signing",
    APP_URL: "http://localhost:3000",
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: vi.fn() },
    conversation: { findFirst: vi.fn() },
  },
}));

vi.mock("@/lib/inngest", () => ({
  inngest: { send: vi.fn() },
}));

vi.mock("@/lib/inbox/resolve-provider-thread", () => ({
  resolveProviderThread: vi.fn(),
}));

vi.mock("@/lib/inbox/delegate-context", () => ({
  buildInboxDelegateContext: vi.fn(),
}));

vi.mock("@/lib/inbox/compose-delegate-body", () => ({
  composeDelegateBody: vi.fn(),
}));

import { POST } from "@/app/api/inbox/delegate/route";
import { composeDelegateBody } from "@/lib/inbox/compose-delegate-body";
import { buildInboxDelegateContext } from "@/lib/inbox/delegate-context";
import { inngest } from "@/lib/inngest";
import { resolveProviderThread } from "@/lib/inbox/resolve-provider-thread";
import { prisma } from "@/lib/prisma";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const PROVIDER_ACTOR_ID = "22222222-2222-4222-8222-222222222222";
const PROVIDER_THREAD_ID = "33333333-3333-4333-8333-333333333333";

function authedRequest(body: unknown) {
  return new Request("http://localhost/api/inbox/delegate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Village-Tenant-Id": TENANT_ID,
    },
    body: JSON.stringify(body),
  });
}

describe("POST /api/inbox/delegate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.actor.findFirst).mockResolvedValue({ id: PROVIDER_ACTOR_ID } as never);
    vi.mocked(resolveProviderThread).mockResolvedValue(PROVIDER_THREAD_ID);
    vi.mocked(buildInboxDelegateContext).mockResolvedValue({
      source: "inbox_delegate",
      referencedConversationId: "44444444-4444-4444-8444-444444444444",
      customerActorId: "55555555-5555-4555-8555-555555555555",
      contactDisplayName: "Sarah Chen",
      contactKind: "customer",
      channel: "sms",
      emailSubject: null,
      lastCustomerMessageSnippet: "Can you come at 4?",
      lastCustomerAttachments: [],
      pendingConfirmation: false,
      quickAction: "running_late",
    } as never);
    vi.mocked(composeDelegateBody).mockReturnValue(
      "[Inbox · Re: Sarah Chen · sms]\nTell Sarah Chen I'm running late.",
    );
    vi.mocked(inngest.send).mockResolvedValue({} as never);
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue({
      id: "44444444-4444-4444-8444-444444444444",
      participants: [{ actorId: "55555555-5555-4555-8555-555555555555" }],
    } as never);
  });

  it("queues delegate event and returns 202", async () => {
    const res = await POST(
      authedRequest({
        referencedConversationId: "44444444-4444-4444-8444-444444444444",
        customerActorId: "55555555-5555-4555-8555-555555555555",
        quickAction: "running_late",
      }),
    );
    expect(res).toBeDefined();
    const body = await res!.json();

    expect(res!.status).toBe(202);
    expect(body.status).toBe("queued");
    expect(vi.mocked(inngest.send)).toHaveBeenCalledOnce();
  });

  it("returns 400 when neither quick action nor message is provided", async () => {
    const res = await POST(authedRequest({}));
    expect(res).toBeDefined();
    expect(res!.status).toBe(400);
  });

  it("returns 503 when Inngest is unavailable", async () => {
    vi.mocked(inngest.send).mockRejectedValue(
      Object.assign(new Error("fetch failed"), { cause: { code: "ECONNREFUSED" } }),
    );

    const res = await POST(
      authedRequest({
        quickAction: "running_late",
      }),
    );

    expect(res!.status).toBe(503);
    const body = await res!.json();
    expect(body.error).toContain("inngest:dev");
  });
});
