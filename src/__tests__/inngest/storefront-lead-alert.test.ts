import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  send: vi.fn(),
  gaveUp: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/inngest", () => ({ inngest: { createFunction: vi.fn(() => ({})) } }));
vi.mock("@/lib/inbox/storefront-lead-alert", () => ({
  STOREFRONT_LEAD_ALERT_EVENT: "comms/storefront-lead.owner-alert",
  sendStorefrontLeadAlert: m.send,
  recordStorefrontLeadAlertGaveUp: m.gaveUp,
}));

import {
  OWNER_ALERT_RETRY_WAITS,
  runStorefrontLeadAlert,
  type StorefrontLeadAlertSteps,
} from "@/inngest/functions/storefront-lead-alert";
import type { StorefrontLeadAlertInput } from "@/lib/inbox/storefront-lead-alert";

const INPUT = {
  tenantId: "t1",
  leadId: "44444444-4444-4444-8444-444444444444",
} as StorefrontLeadAlertInput;

function steps(waits: Array<{ data: { tenantId: string } } | null> = []) {
  const step = {
    run: vi.fn(async (_id: string, fn: () => Promise<unknown>) => fn()),
    waitForEvent: vi.fn(async () => waits.shift() ?? null),
  };
  return step as typeof step & StorefrontLeadAlertSteps;
}

beforeEach(() => {
  vi.clearAllMocks();
  m.gaveUp.mockResolvedValue(undefined);
});

describe("runStorefrontLeadAlert", () => {
  it("texts the owner on the first try without waiting", async () => {
    m.send.mockResolvedValue({ ok: true, duplicate: false });
    const step = steps();

    const result = await runStorefrontLeadAlert(INPUT, step);

    expect(result).toEqual({ ok: true, duplicate: false, attempts: 1 });
    expect(step.waitForEvent).not.toHaveBeenCalled();
  });

  it("waits for provisioning to finish when the provider actor is missing, then delivers", async () => {
    m.send
      .mockResolvedValueOnce({ ok: false, reason: "no_provider_actor" })
      .mockResolvedValueOnce({ ok: true, duplicate: false });
    const step = steps([{ data: { tenantId: "t1" } }]);

    const result = await runStorefrontLeadAlert(INPUT, step);

    expect(result).toEqual({ ok: true, duplicate: false, attempts: 2 });
    expect(step.waitForEvent).toHaveBeenCalledWith("wait-for-provider-0", {
      event: "comms/provider.ready",
      timeout: "1m",
      if: "async.data.tenantId == event.data.tenantId",
    });
    expect(step.run.mock.calls.map((c) => c[0])).toEqual([
      "send-owner-alert-0",
      "send-owner-alert-1",
    ]);
    expect(m.gaveUp).not.toHaveBeenCalled();
  });

  it("keeps retrying on the backoff schedule when no ready event comes", async () => {
    m.send
      .mockResolvedValueOnce({ ok: false, reason: "no_provider_actor" })
      .mockResolvedValueOnce({ ok: false, reason: "no_provider_actor" })
      .mockResolvedValueOnce({ ok: true, duplicate: false });
    const step = steps();

    const result = await runStorefrontLeadAlert(INPUT, step);

    expect(result).toMatchObject({ ok: true, attempts: 3 });
    expect(step.waitForEvent.mock.calls.map((c) => (c as unknown[])[1])).toEqual([
      expect.objectContaining({ timeout: "1m" }),
      expect.objectContaining({ timeout: "5m" }),
    ]);
  });

  it("gives up after the bounded schedule and records why", async () => {
    m.send.mockResolvedValue({ ok: false, reason: "no_provider_sms_route" });
    const step = steps();

    const result = await runStorefrontLeadAlert(INPUT, step);

    expect(result).toEqual({
      ok: false,
      reason: "no_provider_sms_route",
      attempts: OWNER_ALERT_RETRY_WAITS.length + 1,
      gaveUp: true,
    });
    expect(step.waitForEvent).toHaveBeenCalledTimes(OWNER_ALERT_RETRY_WAITS.length);
    expect(m.gaveUp).toHaveBeenCalledWith(INPUT, "no_provider_sms_route");
  });

  it("reports a duplicate (already sent) as done", async () => {
    m.send.mockResolvedValue({ ok: true, duplicate: true });

    await expect(runStorefrontLeadAlert(INPUT, steps())).resolves.toEqual({
      ok: true,
      duplicate: true,
      attempts: 1,
    });
  });
});
