import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());
const mockResolveName = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findMany: mockFindMany },
  },
}));

vi.mock("@/lib/identity/customer-name", () => ({
  resolveTenantCustomerName: mockResolveName,
}));

import { findInFlightCustomerGroup } from "@/lib/inbox/in-flight-customer-group";

const REMY_GROUP = "5a3e0000-0000-4000-8000-000000000002";
const REMY_ACTOR = "remy-actor-1";
const BRIAN_GROUP = "5a3e0000-0000-4000-8000-000000000011";
const NOW = new Date("2026-09-11T16:31:29.000Z");

function groupRow(opts: {
  id: string;
  lastInboundAt: Date;
  firstName: string;
  actorId: string;
}) {
  return {
    id: opts.id,
    lastInboundAt: opts.lastInboundAt,
    participants: [
      {
        actorId: opts.actorId,
        actor: { firstName: opts.firstName, lastName: null },
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockResolveName.mockResolvedValue(null);
});

describe("findInFlightCustomerGroup", () => {
  it("returns the Remy group when its last inbound is 30s old", async () => {
    mockFindMany.mockResolvedValue([
      groupRow({
        id: REMY_GROUP,
        lastInboundAt: new Date(NOW.getTime() - 30_000),
        firstName: "Remy",
        actorId: REMY_ACTOR,
      }),
    ]);

    const result = await findInFlightCustomerGroup("tenant-1", { now: NOW });
    expect(result).toMatchObject({
      conversationId: REMY_GROUP,
      customerActorId: REMY_ACTOR,
      customerFirstName: "Remy",
      customerDisplayName: "Remy",
    });
  });

  it("returns null when the last inbound is 20 minutes old", async () => {
    mockFindMany.mockResolvedValue([
      groupRow({
        id: REMY_GROUP,
        lastInboundAt: new Date(NOW.getTime() - 20 * 60_000),
        firstName: "Remy",
        actorId: REMY_ACTOR,
      }),
    ]);

    const result = await findInFlightCustomerGroup("tenant-1", { now: NOW });
    expect(result).toBeNull();
  });

  it("picks the most recent of two in-flight groups", async () => {
    mockFindMany.mockResolvedValue([
      groupRow({
        id: BRIAN_GROUP,
        lastInboundAt: new Date(NOW.getTime() - 120_000),
        firstName: "Bryce",
        actorId: "bryce-actor",
      }),
      groupRow({
        id: REMY_GROUP,
        lastInboundAt: new Date(NOW.getTime() - 15_000),
        firstName: "Remy",
        actorId: REMY_ACTOR,
      }),
    ]);

    const result = await findInFlightCustomerGroup("tenant-1", { now: NOW });
    expect(result?.conversationId).toBe(REMY_GROUP);
    expect(result?.customerFirstName).toBe("Remy");
  });
});
