import { beforeEach, describe, expect, it, vi } from "vitest";

const mockResolveCrewMember = vi.hoisted(() => vi.fn());
const mockGetNextActive = vi.hoisted(() => vi.fn());
const mockUpload = vi.hoisted(() => vi.fn());
const mockConversationFind = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockFetch = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findUnique: (...args: unknown[]) => mockConversationFind(...args) },
    $queryRaw: (...args: unknown[]) => mockQueryRaw(...args),
  },
}));

vi.mock("@/lib/provider/provider-data", () => ({
  resolvePublicCrewMemberId: (...args: unknown[]) => mockResolveCrewMember(...args),
  getCrewNextActiveBooking: (...args: unknown[]) => mockGetNextActive(...args),
}));

vi.mock("@/lib/crew/dispatch-photo-storage", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/crew/dispatch-photo-storage")>();
  return {
    ...actual,
    uploadCrewDispatchPhoto: (...args: unknown[]) => mockUpload(...args),
  };
});

vi.stubGlobal("fetch", mockFetch);

import {
  attachInboundCrewPhotos,
  resolveDispatchIdForCrewPhotos,
} from "@/lib/crew/attach-inbound-photos";

const TENANT = "aaaaaaaa-0000-0000-0000-000000000001";
const ACTOR = "bbbbbbbb-0000-0000-0000-000000000002";
const CONV = "cccccccc-0000-0000-0000-000000000003";
const DISPATCH = "dddddddd-0000-0000-0000-000000000004";
const BOOKING = "eeeeeeee-0000-0000-0000-000000000005";
const MEMBER = "ffffffff-0000-0000-0000-000000000006";

describe("resolveDispatchIdForCrewPhotos", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("team_group uses conversation.jobId + sender crew member dispatch", async () => {
    mockConversationFind.mockResolvedValue({ jobId: BOOKING });
    mockResolveCrewMember.mockResolvedValue(MEMBER);
    mockQueryRaw.mockResolvedValue([{ id: DISPATCH }]);

    const id = await resolveDispatchIdForCrewPhotos({
      tenantId: TENANT,
      actorId: ACTOR,
      conversationId: CONV,
      mode: "team_group",
    });

    expect(id).toBe(DISPATCH);
    expect(mockGetNextActive).not.toHaveBeenCalled();
  });

  it("crew_dm uses getCrewNextActiveBooking when unambiguous", async () => {
    mockGetNextActive.mockResolvedValue({
      status: "booking",
      bookingId: BOOKING,
      dispatchId: DISPATCH,
      crewMemberId: MEMBER,
      customerFirstName: "Pat",
      scheduledAt: new Date(),
    });

    const id = await resolveDispatchIdForCrewPhotos({
      tenantId: TENANT,
      actorId: ACTOR,
      conversationId: CONV,
      mode: "crew_dm",
    });

    expect(id).toBe(DISPATCH);
  });

  it("returns null when multiple open bookings are ambiguous", async () => {
    mockGetNextActive.mockResolvedValue({
      status: "ambiguous",
      crewMemberId: MEMBER,
      options: [
        { dispatchId: "d1", bookingId: "b1", clientFirstName: "A", scheduledAt: new Date() },
        { dispatchId: "d2", bookingId: "b2", clientFirstName: "B", scheduledAt: new Date() },
      ],
    });

    const id = await resolveDispatchIdForCrewPhotos({
      tenantId: TENANT,
      actorId: ACTOR,
      conversationId: CONV,
      mode: "crew_dm",
    });

    expect(id).toBeNull();
  });
});

describe("attachInboundCrewPhotos", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConversationFind.mockResolvedValue({ jobId: BOOKING });
    mockResolveCrewMember.mockResolvedValue(MEMBER);
    mockQueryRaw.mockResolvedValue([{ id: DISPATCH }]);
    mockUpload.mockResolvedValue("photo-1");
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    });
  });

  it("skips non-crew roles", async () => {
    const result = await attachInboundCrewPhotos({
      tenantId: TENANT,
      actorId: ACTOR,
      conversationId: CONV,
      mode: "team_group",
      role: "provider",
      attachments: [
        { url: "https://blooio.com/a.jpg", mimeType: "image/jpeg", sizeBytes: 3 },
      ],
    });
    expect(result).toEqual({ attached: 0, dispatchId: null });
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it("fetches image MMS and uploads to Village for the resolved dispatch", async () => {
    const result = await attachInboundCrewPhotos({
      tenantId: TENANT,
      actorId: ACTOR,
      conversationId: CONV,
      mode: "team_group",
      role: "crew",
      attachments: [
        { url: "https://blooio.com/a.jpg", mimeType: "image/jpeg", sizeBytes: 3 },
        { url: "https://blooio.com/notes.pdf", mimeType: "application/pdf", sizeBytes: 9 },
      ],
    });

    expect(result).toEqual({ attached: 1, dispatchId: DISPATCH });
    expect(mockUpload).toHaveBeenCalledTimes(1);
    expect(mockUpload).toHaveBeenCalledWith(
      expect.objectContaining({
        providerProfileId: TENANT,
        dispatchId: DISPATCH,
        mimeType: "image/jpeg",
        fileName: "a.jpg",
      }),
    );
  });
});
