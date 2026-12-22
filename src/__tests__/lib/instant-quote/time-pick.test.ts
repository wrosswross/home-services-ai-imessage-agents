import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindFirst = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { conversationEvent: { findFirst: mockFindFirst } } }));

import {
  findRecordedTimePick,
  formatTimePickDated,
  formatTimePickLabel,
  isSameTimePick,
  wallClockToOffsetIso,
} from "@/lib/instant-quote/time-pick";

beforeEach(() => vi.clearAllMocks());

describe("time pick helpers", () => {
  it("turns the stored wall clock into the offset ISO send_calendar_invite takes", () => {
    expect(wallClockToOffsetIso("2026-10-27T09:00:00.000Z", "America/New_York")).toBe(
      "2026-10-27T09:00:00-04:00",
    );
    // After the November DST change.
    expect(wallClockToOffsetIso("2026-11-10T14:30:00.000Z", "America/Chicago")).toBe(
      "2026-11-10T14:30:00-06:00",
    );
  });

  it("labels the slot in the provider's language", () => {
    expect(formatTimePickLabel("2026-10-27T09:00:00.000Z", "en")).toBe("Tuesday at 9 AM");
    expect(formatTimePickLabel("2026-10-27T13:30:00.000Z", "en")).toBe("Tuesday at 1:30 PM");
    expect(formatTimePickLabel("2026-10-27T09:00:00.000Z", "es")).toBe("martes a las 9:00");
    expect(formatTimePickLabel("2026-10-27T09:00:00.000Z", "uk")).toBe("вівторок о 9:00");
    expect(formatTimePickDated("2026-10-27T09:00:00.000Z")).toBe("Tue, Oct 27 at 9 AM");
  });

  it("reads the recorded pick for a lead off the event spine", async () => {
    // Rows from before `via` existed came from the quiz.
    mockFindFirst.mockResolvedValue({
      id: "hold-1",
      metadata: { scheduledAt: "2026-10-27T09:00:00.000Z", label: "Tuesday at 9 AM" },
    });
    await expect(findRecordedTimePick("t1", "lead-1")).resolves.toEqual({
      scheduledAt: "2026-10-27T09:00:00.000Z",
      label: "Tuesday at 9 AM",
      holdId: "hold-1",
      via: "form",
    });
    expect(mockFindFirst.mock.calls[0]![0].where).toEqual({
      tenantId: "t1",
      AND: [
        { metadata: { path: ["source"], equals: "instant_quote_time_pick" } },
        { metadata: { path: ["leadId"], equals: "lead-1" } },
      ],
    });

    mockFindFirst.mockResolvedValue({
      id: "hold-2",
      metadata: { scheduledAt: "2026-10-27T09:00:00.000Z", label: "Tuesday at 9 AM", via: "text" },
    });
    await expect(findRecordedTimePick("t1", "lead-1")).resolves.toMatchObject({
      holdId: "hold-2",
      via: "text",
    });

    mockFindFirst.mockResolvedValue(null);
    await expect(findRecordedTimePick("t1", "lead-1")).resolves.toBeNull();
  });

  it("matches the same slot regardless of ISO precision", () => {
    expect(
      isSameTimePick({ scheduledAt: "2026-10-27T09:00:00Z" }, { scheduledAt: "2026-10-27T09:00:00.000Z" }),
    ).toBe(true);
    expect(
      isSameTimePick({ scheduledAt: "2026-10-27T09:00:00Z" }, { scheduledAt: "2026-10-27T10:00:00.000Z" }),
    ).toBe(false);
  });
});
