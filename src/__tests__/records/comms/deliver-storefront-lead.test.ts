// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  class CommsNotConfiguredError extends Error {}
  return { fetch: vi.fn(), send: vi.fn(), CommsNotConfiguredError };
});

vi.mock("@/records/lib/comms/server", () => ({
  signedCommsFetch: m.fetch,
  CommsNotConfiguredError: m.CommsNotConfiguredError,
}));
vi.mock("@/records/inngest/client", () => ({ inngest: { send: m.send } }));

import {
  deliverStorefrontLead,
  STOREFRONT_LEAD_DELIVERY_RETRY_EVENT,
} from "@/records/lib/comms/deliver-storefront-lead";

const LEAD_ID = "55555555-5555-4555-8555-555555555555";
const input = {
  providerProfileId: "p1",
  leadId: LEAD_ID,
  payload: { customerName: "Sarah", customerPhone: "4045550142", body: "Hi", leadId: LEAD_ID },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const sleep = vi.fn(async () => undefined);

beforeEach(() => {
  vi.clearAllMocks();
  m.send.mockResolvedValue({ ids: ["evt"] });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("deliverStorefrontLead", () => {
  it("delivers on the first try and posts the payload to storefront-lead", async () => {
    m.fetch.mockResolvedValue(json({ ok: true }, 201));
    expect(await deliverStorefrontLead(input, { sleep })).toEqual({
      status: "delivered",
      attempts: 1,
    });
    expect(m.fetch).toHaveBeenCalledWith("p1", "/api/inbox/storefront-lead", {
      method: "POST",
      body: JSON.stringify(input.payload),
    });
    expect(sleep).not.toHaveBeenCalled();
    expect(m.send).not.toHaveBeenCalled();
  });

  it("retries network errors, 5xx, and { ok: false } with backoff, then succeeds", async () => {
    m.fetch
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(json({ ok: false, reason: "internal_error" }, 500))
      .mockResolvedValueOnce(json({ ok: true }, 201));
    expect(await deliverStorefrontLead(input, { sleep })).toEqual({
      status: "delivered",
      attempts: 3,
    });
    expect(sleep.mock.calls).toEqual([[250], [750]]);
  });

  it("retries a 200 with { ok: false } and a transient reason", async () => {
    m.fetch
      .mockResolvedValueOnce(json({ ok: false, reason: "referenced_conversation_not_found" }))
      .mockResolvedValueOnce(json({ ok: true }, 201));
    expect((await deliverStorefrontLead(input, { sleep })).status).toBe("delivered");
  });

  it("queues a durable retry with the leadId after three failures", async () => {
    m.fetch.mockResolvedValue(json({ error: "boom" }, 503));
    expect(await deliverStorefrontLead(input, { sleep })).toEqual({
      status: "retryable_failure",
      attempts: 3,
      reason: "http_503",
    });
    expect(m.fetch).toHaveBeenCalledTimes(3);
    expect(m.send).toHaveBeenCalledWith({
      name: STOREFRONT_LEAD_DELIVERY_RETRY_EVENT,
      id: `storefront-lead-delivery:${LEAD_ID}`,
      data: { ...input, lastError: "http_503" },
    });
  });

  it("logs the leadId when even the durable retry cannot be queued", async () => {
    m.fetch.mockRejectedValue(new TypeError("fetch failed"));
    m.send.mockRejectedValue(new Error("inngest down"));
    expect((await deliverStorefrontLead(input, { sleep })).status).toBe("retryable_failure");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("retry could not be queued"),
      expect.objectContaining({ leadId: LEAD_ID }),
    );
  });

  it("stops on a permanent rejection and logs it", async () => {
    m.fetch.mockResolvedValue(json({ ok: false, reason: "invalid_phone" }));
    expect(await deliverStorefrontLead(input, { sleep })).toEqual({
      status: "permanent_failure",
      attempts: 1,
      reason: "invalid_phone",
    });
    expect(m.send).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("rejected"),
      expect.objectContaining({ leadId: LEAD_ID, reason: "invalid_phone" }),
    );
  });

  it("follows comms' explicit retryable flag", async () => {
    m.fetch
      .mockResolvedValueOnce(
        json({ ok: false, reason: "owner_alert_queue_failed", retryable: true }, 503),
      )
      .mockResolvedValueOnce(json({ ok: true, duplicate: true }, 200));
    expect(await deliverStorefrontLead(input, { sleep })).toEqual({
      status: "delivered",
      attempts: 2,
    });

    m.fetch.mockReset().mockResolvedValue(
      json({ ok: false, reason: "invalid_phone", retryable: false }, 422),
    );
    expect(await deliverStorefrontLead(input, { sleep })).toMatchObject({
      status: "permanent_failure",
      reason: "invalid_phone",
    });
  });

  it("does not retry a 400", async () => {
    m.fetch.mockResolvedValue(json({ error: "Invalid request body" }, 400));
    expect((await deliverStorefrontLead(input, { sleep })).status).toBe("permanent_failure");
    expect(m.fetch).toHaveBeenCalledTimes(1);
  });

  it("does nothing when comms is not configured", async () => {
    m.fetch.mockRejectedValue(new m.CommsNotConfiguredError());
    expect(await deliverStorefrontLead(input, { sleep })).toEqual({ status: "not_configured" });
    expect(m.fetch).toHaveBeenCalledTimes(1);
    expect(m.send).not.toHaveBeenCalled();
  });
});
