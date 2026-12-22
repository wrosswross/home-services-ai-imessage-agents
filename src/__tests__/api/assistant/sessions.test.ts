import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: vi.fn() },
    conversation: { create: vi.fn(), findMany: vi.fn() },
    conversationParticipant: { create: vi.fn() },
  },
}));

vi.mock("@/lib/env", () => ({
  env: {
    NODE_ENV: "test",
    COMMS_INTERNAL_SECRET: undefined,
  },
}));

import { prisma } from "@/lib/prisma";
import { GET, POST } from "@/app/api/assistant/sessions/route";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";

function authedRequest(method: string) {
  return new Request("http://localhost/api/assistant/sessions", {
    method,
    headers: { "X-Village-Tenant-Id": TENANT_ID },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("assistant sessions routes", () => {
  it("POST creates a provider_dm app conversation and returns its id", async () => {
    vi.mocked(prisma.actor.findFirst).mockResolvedValue({ id: "actor-1" } as never);
    vi.mocked(prisma.conversation.create).mockResolvedValue({ id: "conv-1" } as never);
    vi.mocked(prisma.conversationParticipant.create).mockResolvedValue({} as never);

    const res = await POST(authedRequest("POST"));

    expect(res!.status).toBe(201);
    expect(await res!.json()).toEqual({ id: "conv-1" });
    expect(vi.mocked(prisma.conversation.create).mock.calls[0]![0]).toMatchObject({
      data: {
        tenantId: TENANT_ID,
        mode: "provider_dm",
        primaryChannel: "app",
        channels: ["app"],
      },
    });
    expect(vi.mocked(prisma.conversationParticipant.create).mock.calls[0]![0]).toMatchObject({
      data: { conversationId: "conv-1", actorId: "actor-1", role: "provider" },
    });
  });

  it("GET lists app sessions (id, subject, lastOutboundAt, updatedAt)", async () => {
    const lastOutboundAt = new Date("2026-07-01T12:00:00.000Z");
    vi.mocked(prisma.conversation.findMany).mockResolvedValue([
      {
        id: "conv-1",
        subject: "Quote for Karen",
        lastOutboundAt,
        createdAt: new Date("2026-07-01T11:00:00.000Z"),
        updatedAt: new Date("2026-07-01T12:05:00.000Z"),
        // listAppSessions always selects `messages` (take: 1) for the preview,
        // so Prisma always returns the relation. The fixture must include it.
        messages: [],
      },
    ] as never);

    const res = await GET(authedRequest("GET"));

    expect(res!.status).toBe(200);
    expect(await res!.json()).toEqual({
      sessions: [
        {
          id: "conv-1",
          subject: "Quote for Karen",
          lastOutboundAt: "2026-07-01T12:00:00.000Z",
          createdAt: "2026-07-01T11:00:00.000Z",
          updatedAt: "2026-07-01T12:05:00.000Z",
          // Part of the response shape; null when the session has no messages.
          lastMessagePreview: null,
        },
      ],
    });
  });

  it("rejects requests without tenant auth", async () => {
    const res = await GET(new Request("http://localhost/api/assistant/sessions"));
    expect(res!.status).toBe(401);
  });
});
