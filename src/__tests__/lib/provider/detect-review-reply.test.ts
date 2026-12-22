import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockMessageFindFirst = vi.hoisted(() => vi.fn());
const mockEventFindMany = vi.hoisted(() => vi.fn());
const mockParticipantFindFirst = vi.hoisted(() => vi.fn());
const mockEndpointFindFirst = vi.hoisted(() => vi.fn());
const mockBlooioSend = vi.hoisted(() => vi.fn());
const mockLoadAndResolveSend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    message: { findFirst: mockMessageFindFirst },
    conversationEvent: { findMany: mockEventFindMany },
    conversationParticipant: { findFirst: mockParticipantFindFirst },
    channelEndpoint: { findFirst: mockEndpointFindFirst },
  },
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: mockBlooioSend },
}));
vi.mock("@/lib/env", () => ({
  env: { APP_URL: "http://localhost:3000", VILLAGE_APP_URL: "https://village.example.com" },
}));
vi.mock("@/lib/messaging/gate-customer-send", () => ({
  loadAndResolveSend: mockLoadAndResolveSend,
  enqueueDeferredSms: vi.fn(),
  resolvedChannelsInclude: () => true,
}));

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { detectReviewReply, extractRating } from "@/lib/provider/detect-review-reply";

describe("extractRating", () => {
  it.each([
    ["5", 5],
    [" 4 ", 4],
    ["3.", 3],
    ["5!", 5],
    ["5.0", 5],
    ["4.0 stars", 4],
    ["5 stars", 5],
    ["1 star", 1],
    ["4 Stars!", 4],
    ["5/5", 5],
    ["4 / 5", 4],
    ["5 out of 5", 5],
    ["3 OUT OF 5", 3],
    ["five stars", 5],
    ["Two star", 2],
    ["⭐⭐⭐⭐⭐", 5],
    ["⭐️⭐️", 2],
    ["⭐ ⭐ ⭐ ⭐", 4],
    ["5⭐", 5],
    ["5 ⭐⭐⭐⭐⭐", 5],
    ["⭐⭐⭐⭐⭐ Excellent experience", 5],
    ["⭐⭐⭐⭐⭐ Excellent experience!", 5],
    ["⭐⭐⭐⭐ great", 4],
    ["⭐⭐⭐⭐⭐ Excelente servicio", 5],
  ])("reads %j as %i", (body, rating) => {
    expect(extractRating(body)).toBe(rating);
  });

  it.each([
    "thanks!",
    "5 stars, great job",
    "⭐⭐⭐⭐⭐ Great job, see you next spring",
    "3 trees by Friday",
    "5 more minutes",
    "come at 5",
    "4.5",
    "6",
    "0",
    "five",
    "10/10",
    "5 out of 10",
    "I'd give it 4/5",
    "⭐⭐⭐⭐⭐⭐",
    "",
  ])("leaves %j for the agent", (body) => {
    expect(extractRating(body)).toBeNull();
  });
});

const TENANT = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "44444444-4444-4444-8444-444444444444";
const CONV = "22222222-2222-4222-8222-222222222222";
const ACTOR = "55555555-5555-4555-8555-555555555555";
const BOOKING = "33333333-3333-4333-8333-333333333333";

function openRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: "rr-1",
    provider_profile_id: TENANT,
    booking_id: BOOKING,
    conversation_id: `booking:${BOOKING}`,
    customer_phone: "+14045550100",
    token: "TOKEN123",
    ...overrides,
  };
}

function baseOpts(overrides: Partial<Parameters<typeof detectReviewReply>[0]> = {}) {
  return {
    tenantId: TENANT,
    conversationId: CONV,
    mode: "customer_group",
    actorId: ACTOR,
    senderPhone: "+14045550100",
    body: "5",
    fromPhoneE164: "+14045559999",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([openRequest()]);
  mockMessageFindFirst.mockResolvedValue({ id: "msg-1" });
  mockEventFindMany.mockResolvedValue([]);
  mockParticipantFindFirst.mockResolvedValue(null);
  mockLoadAndResolveSend.mockResolvedValue({ outcome: "send", channels: ["text"] });
  mockBlooioSend.mockResolvedValue({ ok: true });
});

describe("detectReviewReply in a provider-owned thread", () => {
  it("bounces a bare rating when this provider sent the link in this conversation", async () => {
    const result = await detectReviewReply(baseOpts());
    expect(result).toEqual({ matched: true, bounced: true });

    const sql = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.text).toMatch(/provider_profile_id = \$2::uuid/);
    expect(sql.values).toEqual(["+14045550100", TENANT]);
    expect(mockMessageFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          conversationId: CONV,
          direction: "outbound",
          body: { contains: "TOKEN123" },
        }),
      }),
    );
    expect(mockBlooioSend).toHaveBeenCalledWith(
      expect.objectContaining({
        toPhoneE164: "+14045550100",
        body: expect.stringContaining("/reviews/TOKEN123"),
      }),
    );
  });

  it("accepts the ask's dispatch record when the stored text has no link", async () => {
    mockMessageFindFirst.mockResolvedValue(null);
    mockEventFindMany.mockResolvedValue([{ conversationId: CONV, customerActorId: ACTOR }]);
    const result = await detectReviewReply(baseOpts());
    expect(result.matched).toBe(true);
    expect(mockEventFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: TENANT,
          OR: [
            {
              metadata: {
                path: ["dispatchIdempotencyKey"],
                equals: `customer-status:${BOOKING}:review_request`,
              },
            },
          ],
        },
      }),
    );
  });

  it("ignores a rating when the link went to a different conversation", async () => {
    mockMessageFindFirst.mockResolvedValue(null);
    mockEventFindMany.mockResolvedValue([{ conversationId: "other-conv", customerActorId: ACTOR }]);
    const result = await detectReviewReply(baseOpts());
    expect(result).toEqual({ matched: false });
    expect(mockBlooioSend).not.toHaveBeenCalled();
  });

  it("ignores a rating when this provider has no open request (other tenant)", async () => {
    mockQueryRaw.mockResolvedValue([]);
    const result = await detectReviewReply(baseOpts({ tenantId: TENANT_B }));
    expect(result).toEqual({ matched: false });
    const sql = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.values).toContain(TENANT_B);
    expect(mockMessageFindFirst).not.toHaveBeenCalled();
  });

  it("does not even look up requests for a non-rating message", async () => {
    const result = await detectReviewReply(baseOpts({ body: "5 more minutes please" }));
    expect(result).toEqual({ matched: false });
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("never treats a provider or crew text as a rating", async () => {
    for (const mode of ["provider_dm", "crew_dm", "team_group", "parent_dm"]) {
      const result = await detectReviewReply(baseOpts({ mode }));
      expect(result).toEqual({ matched: false });
    }
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });
});

describe("detectReviewReply on the shared number (house-tenant 1:1)", () => {
  const house = () =>
    baseOpts({ tenantId: VILLAGE_HOUSE_TENANT_ID, mode: "homeowner_dm", conversationId: "house-conv" });

  it("finds the provider's request by the sender's phone and bounces", async () => {
    mockMessageFindFirst.mockResolvedValue(null);
    mockEventFindMany.mockResolvedValue([{ conversationId: "provider-thread", customerActorId: ACTOR }]);

    const result = await detectReviewReply(house());

    expect(result).toEqual({ matched: true, bounced: true });
    const sql = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.values).toEqual(["+14045550100"]);
    expect(sql.text).not.toMatch(/provider_profile_id =/);
    expect(mockLoadAndResolveSend).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: TENANT, messageType: "reviewRatingBounce" }),
    );
  });

  it("matches the link to this customer's actor in any of the provider's threads", async () => {
    const result = await detectReviewReply(house());
    expect(result.matched).toBe(true);
    expect(mockMessageFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          conversation: {
            tenantId: TENANT,
            participants: { some: { actorId: ACTOR } },
          },
          body: { contains: "TOKEN123" },
        }),
      }),
    );
  });

  it("accepts a dispatch record from a thread this customer is in", async () => {
    mockMessageFindFirst.mockResolvedValue(null);
    mockEventFindMany.mockResolvedValue([{ conversationId: "group-1", customerActorId: null }]);
    mockParticipantFindFirst.mockResolvedValue({ id: "p1" });
    const result = await detectReviewReply(house());
    expect(result.matched).toBe(true);
    expect(mockParticipantFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { conversationId: "group-1", actorId: ACTOR } }),
    );
  });

  it("falls through when the link never reached this customer", async () => {
    mockMessageFindFirst.mockResolvedValue(null);
    mockEventFindMany.mockResolvedValue([]);
    const result = await detectReviewReply(house());
    expect(result).toEqual({ matched: false });
    expect(mockBlooioSend).not.toHaveBeenCalled();
  });

  it("falls through when two providers both have an open request (ambiguous)", async () => {
    mockQueryRaw.mockResolvedValue([
      openRequest(),
      openRequest({ id: "rr-2", provider_profile_id: TENANT_B, token: "TOKENB" }),
    ]);
    const result = await detectReviewReply(house());
    expect(result).toEqual({ matched: false });
    expect(mockBlooioSend).not.toHaveBeenCalled();
    expect(mockLoadAndResolveSend).not.toHaveBeenCalled();
  });

  it("uses the one provider whose link was sent when another provider's was not", async () => {
    mockQueryRaw.mockResolvedValue([
      openRequest({ id: "rr-2", provider_profile_id: TENANT_B, token: "TOKENB", booking_id: null, conversation_id: "booking:x" }),
      openRequest(),
    ]);
    mockMessageFindFirst.mockImplementation(async (args: { where: { body: { contains: string } } }) =>
      args.where.body.contains === "TOKEN123" ? { id: "m" } : null,
    );
    const result = await detectReviewReply(house());
    expect(result.matched).toBe(true);
    expect(mockBlooioSend).toHaveBeenCalledWith(
      expect.objectContaining({ body: expect.stringContaining("/reviews/TOKEN123") }),
    );
  });
});
