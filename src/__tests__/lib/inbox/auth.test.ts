import { beforeEach, describe, expect, it, vi } from "vitest";

const mockEnv = vi.hoisted(() => ({
  NODE_ENV: "production" as "production" | "test",
  COMMS_INTERNAL_SECRET: "0123456789abcdef0123456789abcdef",
}));

vi.mock("@/lib/env", () => ({ env: mockEnv }));

import { resolveInboxTenantId } from "@/lib/inbox/auth";
import {
  buildInternalSignatureHeaders,
  INTERNAL_SIGNATURE_HEADER,
} from "@/lib/inbox/internal-signature";

const tenantId = "11111111-1111-4111-8111-111111111111";

describe("inbox tenant authentication", () => {
  beforeEach(() => {
    mockEnv.NODE_ENV = "production";
  });

  it("accepts a fresh signature bound to the forwarded tenant", () => {
    const headers = buildInternalSignatureHeaders(
      mockEnv.COMMS_INTERNAL_SECRET,
      tenantId,
    );

    expect(
      resolveInboxTenantId(
        new Request("https://comms.example.test/api/settings/preferences", {
          headers,
        }),
      ),
    ).toEqual({ ok: true, tenantId });
  });

  it("rejects unsigned, altered, and expired production requests", () => {
    const signed = buildInternalSignatureHeaders(
      mockEnv.COMMS_INTERNAL_SECRET,
      tenantId,
    );
    const altered = new Headers(signed);
    altered.set(INTERNAL_SIGNATURE_HEADER, "00".repeat(32));
    const expired = buildInternalSignatureHeaders(
      mockEnv.COMMS_INTERNAL_SECRET,
      tenantId,
      Date.now() - 6 * 60_000,
    );

    for (const headers of [
      { "x-village-tenant-id": tenantId },
      altered,
      expired,
    ]) {
      expect(
        resolveInboxTenantId(
          new Request("https://comms.example.test/api/settings/preferences", {
            headers,
          }),
        ),
      ).toMatchObject({ ok: false, status: 401 });
    }
  });

  it("in test, still accepts an unsigned tenant header", () => {
    mockEnv.NODE_ENV = "test";
    expect(
      resolveInboxTenantId(
        new Request("https://comms.example.test/api/inbox/booking-notify", {
          headers: { "x-village-tenant-id": tenantId },
        }),
      ),
    ).toEqual({ ok: true, tenantId });
  });

  it("in test, verifies HMAC when Village signature headers are present", () => {
    mockEnv.NODE_ENV = "test";
    const headers = buildInternalSignatureHeaders(
      mockEnv.COMMS_INTERNAL_SECRET,
      tenantId,
    );

    expect(
      resolveInboxTenantId(
        new Request("https://comms.example.test/api/inbox/storefront-booking", {
          headers,
        }),
      ),
    ).toEqual({ ok: true, tenantId });
  });

  it("in test, rejects a bad signature even when a tenant header is present", () => {
    mockEnv.NODE_ENV = "test";
    const signed = buildInternalSignatureHeaders(
      mockEnv.COMMS_INTERNAL_SECRET,
      tenantId,
    );
    const altered = new Headers(signed);
    altered.set(INTERNAL_SIGNATURE_HEADER, "00".repeat(32));

    expect(
      resolveInboxTenantId(
        new Request("https://comms.example.test/api/inbox/storefront-booking", {
          headers: altered,
        }),
      ),
    ).toMatchObject({ ok: false, status: 401 });
  });
});
