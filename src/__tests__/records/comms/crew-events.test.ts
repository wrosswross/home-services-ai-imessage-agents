import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn();

vi.mock("@/records/inngest/client", () => ({
  inngest: { send: (...a: unknown[]) => send(...a) },
}));

import { emitCrewDispatched, emitCrewRevoked } from "@/records/lib/comms/crew-events";

describe("emitCrewDispatched", () => {
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("normalizes a bare US phone to E.164 and splits the name", async () => {
    await emitCrewDispatched({
      providerProfileId: "p1",
      name: "Jordan Rivera",
      phone: "(415) 555-0134",
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      name: "comms/crew.dispatched",
      data: {
        providerProfileId: "p1",
        phoneE164: "+14155550134",
        firstName: "Jordan",
        lastName: "Rivera",
      },
    });
  });

  it("keeps multi-word last names together", async () => {
    await emitCrewDispatched({
      providerProfileId: "p1",
      name: "Maria De La Cruz",
      phone: "+14155550100",
    });
    expect(send.mock.calls[0]![0].data).toMatchObject({
      firstName: "Maria",
      lastName: "De La Cruz",
    });
  });

  it("does not emit when the member has no phone", async () => {
    await emitCrewDispatched({ providerProfileId: "p1", name: "No Phone", phone: null });
    expect(send).not.toHaveBeenCalled();
  });

  // BEHAVIOR CHANGE: this now uses the strict, comms-parity normalizer
  // (src/lib/auth/phone.ts) instead of the lenient auth `toE164`. The old
  // lenient helper never returns "", so a too-short garbage phone like "123"
  // used to produce a bogus "+123" identity sent to comms. Strict
  // normalization correctly treats it as unresolvable and skips the emit.
  it("does not emit for a too-short garbage phone (previously would have sent a bogus identity)", async () => {
    await emitCrewDispatched({ providerProfileId: "p1", name: "Bad Phone", phone: "123" });
    expect(send).not.toHaveBeenCalled();
  });

  it("swallows send errors (provisioning must not break the write)", async () => {
    send.mockRejectedValueOnce(new Error("inngest down"));
    await expect(
      emitCrewDispatched({ providerProfileId: "p1", name: "Al", phone: "+14155550101" }),
    ).resolves.toBeUndefined();
  });
});

describe("emitCrewRevoked", () => {
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it("emits comms/crew.revoked with normalized E.164", async () => {
    await emitCrewRevoked({
      providerProfileId: "p1",
      phoneE164: "(415) 555-0134",
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({
      name: "comms/crew.revoked",
      data: {
        providerProfileId: "p1",
        phoneE164: "+14155550134",
      },
    });
  });

  it("does not emit when phone is null", async () => {
    await emitCrewRevoked({ providerProfileId: "p1", phoneE164: null });
    expect(send).not.toHaveBeenCalled();
  });

  it("does not emit for an unnormalizable phone", async () => {
    await emitCrewRevoked({ providerProfileId: "p1", phoneE164: "123" });
    expect(send).not.toHaveBeenCalled();
  });

  it("swallows send errors (revocation must not break the write)", async () => {
    send.mockRejectedValueOnce(new Error("inngest down"));
    await expect(
      emitCrewRevoked({ providerProfileId: "p1", phoneE164: "+14155550101" }),
    ).resolves.toBeUndefined();
  });
});
