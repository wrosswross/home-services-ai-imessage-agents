import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { isBookingCustomerCommunicationEnabledViaComms } from "@/records/lib/comms/server";

describe("booking-specific customer communication policy", () => {
  beforeEach(() => {
    process.env.COMMS_INTERNAL_SECRET = "x".repeat(32);
    process.env.COMMS_API_URL = "https://comms.example";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.COMMS_INTERNAL_SECRET;
    delete process.env.COMMS_API_URL;
  });

  it("reads the effective booking policy through the signed comms endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        items: [
          {
            id: "appointmentReminders30m",
            effectiveEnabled: false,
          },
        ],
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const enabled = await isBookingCustomerCommunicationEnabledViaComms(
      "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      "appointmentReminders30m",
      true,
    );

    expect(enabled).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://comms.example/api/jobs/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb/communications",
      expect.objectContaining({
        method: "GET",
        cache: "no-store",
      }),
    );
  });
});
