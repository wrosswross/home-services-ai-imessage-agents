import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const envMock = vi.hoisted(() => ({
  env: {
    VILLAGE_APP_URL: "https://village.example.com/",
    COMMS_INTERNAL_SECRET: "s".repeat(32),
  } as Record<string, string | undefined>,
}));
vi.mock("@/lib/env", () => envMock);
const logger = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger }));

import {
  addBookingPageJobPhotos,
  applyBookingPageChange,
  fetchBookingPageStatus,
  planBookingPageChange,
  uploadBookingPageLogo,
} from "@/lib/village/booking-page-client";
import { verifyVillageBodyHmac } from "@/lib/village/body-hmac";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  logger.error.mockReset();
  envMock.env.VILLAGE_APP_URL = "https://village.example.com/";
  envMock.env.COMMS_INTERNAL_SECRET = "s".repeat(32);
});
afterEach(() => vi.unstubAllGlobals());

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1)! as [string, RequestInit];
  const headers = init.headers as Record<string, string>;
  return { url, body: JSON.parse(String(init.body)), raw: String(init.body), headers };
}

describe("booking page client", () => {
  it("signs the whole body, provider id included, and returns the preview token", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          applied: false,
          noChange: false,
          lines: ["Add X"],
          confirmToken: "tok.sig",
          issuedAt: "2026-10-21T12:00:00.000Z",
        }),
      ),
    );
    const res = await planBookingPageChange({
      providerProfileId: "tenant-A",
      kind: "services",
      input: [{ action: "add" }],
    });
    expect(res).toEqual({
      ok: true,
      noChange: false,
      lines: ["Add X"],
      confirmToken: "tok.sig",
      issuedAt: Date.parse("2026-10-21T12:00:00.000Z"),
    });

    const call = lastCall();
    expect(call.url).toBe("https://village.example.com/api/internal/comms/booking-page");
    expect(call.body).toEqual({
      providerProfileId: "tenant-A",
      action: "plan",
      kind: "services",
      input: [{ action: "add" }],
    });
    expect(
      verifyVillageBodyHmac({
        secret: "s".repeat(32),
        timestamp: call.headers["x-village-timestamp"] ?? null,
        signature: call.headers["x-village-signature"] ?? null,
        rawBody: call.raw,
      }),
    ).toBe(true);
  });

  it("saves with only the preview token", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ applied: true, noChange: false, lines: ["Add X"] })),
    );
    const res = await applyBookingPageChange({ providerProfileId: "tenant-A", confirmToken: "tok.sig" });
    expect(res).toEqual({ ok: true, applied: true, noChange: false, lines: ["Add X"] });
    expect(lastCall().body).toEqual({
      providerProfileId: "tenant-A",
      action: "apply",
      confirmToken: "tok.sig",
    });
  });

  it("passes Village's error text through", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "No service called Mulch." }), { status: 404 }),
    );
    const res = await fetchBookingPageStatus("tenant-A");
    expect(res).toEqual({ ok: false, status: 404, error: "No service called Mulch." });
  });

  it("uses Village's production origin when VILLAGE_APP_URL is unset", async () => {
    envMock.env.VILLAGE_APP_URL = undefined;
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, applied: true, replaced: false })));
    const res = await uploadBookingPageLogo({
      providerProfileId: "tenant-A",
      base64: "AAAA",
      fileName: "logo.png",
      replace: false,
    });
    expect(res).toEqual({ ok: true, applied: true, replaced: false });
    expect(lastCall().url).toBe("https://village.example.com/api/internal/comms/profile-photo");
  });

  it("fails closed, with an error log, only when the shared secret is missing", async () => {
    envMock.env.COMMS_INTERNAL_SECRET = undefined;
    const res = await uploadBookingPageLogo({
      providerProfileId: "tenant-A",
      base64: "AAAA",
      fileName: "logo.png",
      replace: false,
    });
    expect(res).toMatchObject({ ok: false, status: 503 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      "village_booking_page.not_configured",
      expect.objectContaining({ missing: "COMMS_INTERNAL_SECRET" }),
    );
  });

  it("logs when Village refuses the signed call itself", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "Unauthorized" }), { status: 401 }));
    const res = await fetchBookingPageStatus("tenant-A");
    expect(res).toEqual({ ok: false, status: 401, error: "Unauthorized" });
    expect(logger.error).toHaveBeenCalledWith("village_booking_page.rejected", {
      path: "/api/internal/comms/booking-page",
      status: 401,
    });
  });

  it("does not log a provider's bad input as a setup fault", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ error: "Too small" }), { status: 400 }));
    await fetchBookingPageStatus("tenant-A");
    expect(logger.error).not.toHaveBeenCalled();
  });
  it("sends job photos, signed, to Village's job-photos endpoint", async () => {
    const saved = {
      ok: true,
      projectId: "p1",
      name: "Deck stain",
      photos: ["before", "after"],
      published: true,
      bookingPageUrl: "https://village.example.com/s/x",
    };
    fetchMock.mockResolvedValue(new Response(JSON.stringify(saved)));
    const result = await addBookingPageJobPhotos({
      providerProfileId: "tenant-A",
      before: { base64: "QQ==", fileName: "a.jpg" },
      after: { base64: "Qg==", fileName: "b.jpg" },
      caption: "Deck stain",
      idempotencyKey: "k".repeat(64),
    });
    expect(result).toEqual(saved);
    const call = lastCall();
    expect(call.url).toBe("https://village.example.com/api/internal/comms/job-photos");
    expect(call.body).toMatchObject({
      providerProfileId: "tenant-A",
      before: { base64: "QQ==", fileName: "a.jpg" },
      after: { base64: "Qg==", fileName: "b.jpg" },
      caption: "Deck stain",
    });
    expect(
      verifyVillageBodyHmac({
        secret: "s".repeat(32),
        timestamp: call.headers["x-village-timestamp"] ?? null,
        signature: call.headers["x-village-signature"] ?? null,
        rawBody: call.raw,
      }),
    ).toBe(true);
  });
});
