import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireInboxTenant = vi.hoisted(() => vi.fn());
const mockLoadProjection = vi.hoisted(() => vi.fn());
const mockPreviewProjection = vi.hoisted(() => vi.fn());
const mockUpdateOverrides = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/api-handler", () => ({
  requireInboxTenant: mockRequireInboxTenant,
}));

vi.mock("@/lib/provider/job-communication-data", () => ({
  JobCommunicationNotFoundError: class extends Error {},
  loadJobCommunicationProjection: mockLoadProjection,
  previewJobCommunications: mockPreviewProjection,
  updateJobCommunicationOverrides: mockUpdateOverrides,
}));

import { GET, PATCH } from "@/app/api/jobs/[id]/communications/route";
import { POST } from "@/app/api/jobs/communications/preview/route";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireInboxTenant.mockReturnValue({ tenantId: "tenant-1" });
  mockLoadProjection.mockResolvedValue([]);
  mockPreviewProjection.mockResolvedValue([]);
  mockUpdateOverrides.mockResolvedValue([]);
});

describe("job communication APIs", () => {
  it("rejects an unsigned request before reading a job", async () => {
    mockRequireInboxTenant.mockReturnValue({
      error: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const response = await GET(
      new Request("http://localhost/api/jobs/job/communications"),
      {
        params: Promise.resolve({ id: "5a3e0000-0000-4000-8000-000000000001" }),
      },
    );

    expect(response).toBeDefined();
    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(401);
    expect(mockLoadProjection).not.toHaveBeenCalled();
  });

  it("scopes detail projection to the signed tenant", async () => {
    const bookingId = "5a3e0000-0000-4000-8000-000000000001";
    await GET(new Request("http://localhost/api/jobs/job/communications"), {
      params: Promise.resolve({ id: bookingId }),
    });

    expect(mockLoadProjection).toHaveBeenCalledWith("tenant-1", bookingId);
  });

  it("uses the signed tenant for unsaved job previews", async () => {
    const response = await POST(
      new Request("http://localhost/api/jobs/communications/preview", {
        method: "POST",
        body: JSON.stringify({
          scheduledAt: "2026-08-26T15:00:00.000Z",
          customerPhone: "+15551234567",
        }),
      }),
    );

    expect(response).toBeDefined();
    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(200);
    expect(mockPreviewProjection).toHaveBeenCalledWith(
      "tenant-1",
      expect.objectContaining({
        scheduledAt: new Date("2026-08-26T15:00:00.000Z"),
        customerPhone: "+15551234567",
      }),
    );
  });

  it("scopes tri-state customer overrides to the signed tenant and booking", async () => {
    const bookingId = "5a3e0000-0000-4000-8000-000000000001";
    const response = await PATCH(
      new Request("http://localhost/api/jobs/job/communications", {
        method: "PATCH",
        body: JSON.stringify({
          overrides: {
            calendarInvites: { enabled: true },
            appointmentConfirmations24h: { enabled: false },
            appointmentReminders30m: {
              enabled: true,
              bodyOverride: "See you soon.",
            },
            statusUpdates: { enabled: false },
            reviewRequests: { enabled: true },
          },
        }),
      }),
      { params: Promise.resolve({ id: bookingId }) },
    );

    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(200);
    expect(mockUpdateOverrides).toHaveBeenCalledWith("tenant-1", bookingId, {
      calendarInvites: { enabled: true },
      appointmentConfirmations24h: { enabled: false },
      appointmentReminders30m: {
        enabled: true,
        bodyOverride: "See you soon.",
      },
      statusUpdates: { enabled: false },
      reviewRequests: { enabled: true },
    });
  });

  it("rejects unresolved placeholders in a body override", async () => {
    const bookingId = "5a3e0000-0000-4000-8000-000000000001";
    const response = await PATCH(
      new Request("http://localhost/api/jobs/job/communications", {
        method: "PATCH",
        body: JSON.stringify({
          overrides: {
            appointmentReminders30m: {
              enabled: true,
              bodyOverride: "Hi [Customer], see you tomorrow.",
            },
          },
        }),
      }),
      { params: Promise.resolve({ id: bookingId }) },
    );

    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(400);
    expect(mockUpdateOverrides).not.toHaveBeenCalled();
  });
});
