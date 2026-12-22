import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  INTERNAL_SIGNATURE_HEADER,
  INTERNAL_TENANT_HEADER,
  INTERNAL_TIMESTAMP_HEADER,
  verifyInternalSignature,
} from "@/records/lib/comms/internal-signature";
import {
  CommsNotConfiguredError,
  signedCommsFetch,
  signedCommsFetchWithRetry,
} from "@/records/lib/comms/server";

const SECRET = "0123456789abcdef0123456789abcdef";
const TENANT_ID = "aaaaaaaa-0001-4000-8000-000000000002";

describe("signedCommsFetch transport seam", () => {
  beforeEach(() => {
    vi.stubEnv("COMMS_INTERNAL_SECRET", SECRET);
    vi.stubEnv("COMMS_API_URL", "https://village-comms.example.test");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("throws when the shared secret is missing", async () => {
    vi.stubEnv("COMMS_INTERNAL_SECRET", "");
    await expect(
      signedCommsFetch(TENANT_ID, "/api/inbox/booking-notify", {
        method: "POST",
        body: "{}",
        fetch: async () => new Response("{}", { status: 200 }),
      }),
    ).rejects.toBeInstanceOf(CommsNotConfiguredError);
  });

  it("signs the request then calls the injected fetch, not the network", async () => {
    const transport = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe(
        "https://village-comms.example.test/api/inbox/storefront-booking",
      );
      const headers = new Headers(init?.headers);
      expect(
        verifyInternalSignature({
          secret: SECRET,
          timestamp: headers.get(INTERNAL_TIMESTAMP_HEADER),
          signature: headers.get(INTERNAL_SIGNATURE_HEADER),
          tenantId: headers.get(INTERNAL_TENANT_HEADER),
        }),
      ).toBe(true);
      expect(headers.get(INTERNAL_TENANT_HEADER)).toBe(TENANT_ID);
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    });

    const res = await signedCommsFetch(TENANT_ID, "/api/inbox/storefront-booking", {
      method: "POST",
      body: JSON.stringify({ bookingId: "aaaaaaaa-0001-4000-8000-000000000099" }),
      fetch: transport,
    });

    expect(res.status).toBe(201);
    expect(transport).toHaveBeenCalledOnce();
  });

  it("signedCommsFetchWithRetry retries 5xx on the injected transport then returns", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-01T12:00:00.000Z"));
    let attempts = 0;
    const transport = vi.fn(async () => {
      attempts += 1;
      if (attempts < 3) return new Response("unavailable", { status: 503 });
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    });

    const pending = signedCommsFetchWithRetry(TENANT_ID, "/api/inbox/storefront-booking", {
      method: "POST",
      body: "{}",
      fetch: transport,
    });
    await vi.runAllTimersAsync();
    const res = await pending;

    expect(res.status).toBe(201);
    expect(attempts).toBe(3);
  });

  it("signedCommsFetchWithRetry returns a 4xx without retrying", async () => {
    const transport = vi.fn(async () => new Response("bad", { status: 400 }));
    const res = await signedCommsFetchWithRetry(TENANT_ID, "/api/inbox/storefront-booking", {
      method: "POST",
      body: "{}",
      fetch: transport,
    });
    expect(res.status).toBe(400);
    expect(transport).toHaveBeenCalledOnce();
  });
});
